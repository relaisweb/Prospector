/** CRM : opportunités (pipeline), activités, tâches. Contrôles côté serveur (§5). */
import { Hono } from "hono";
import { checkTransition, CONTACTED_OR_LATER, nowIso, schemas, torontoDayStartUtc, torontoDay, addDays, shiftDay, type Stage } from "@rwp/shared";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { decodeCursor, encodeCursor } from "../db/index.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { body, query } from "../lib/validate.js";
import type { AppBindings } from "../types.js";
import { auditStmt } from "../services/audit-log.js";
import { channelEligibility } from "../services/eligibility.js";
import { loadSettings, type Settings } from "../services/settings.js";
import { applySuppression } from "../services/suppression.js";


export const crmRoutes = new Hono<AppBindings>();

const OPEN_EARLY: Stage[] = ["NEW", "TO_REVIEW", "READY"];

async function activeSuppression(db: Db, companyId: string, channel: "PHONE" | "EMAIL" | "ALL"): Promise<boolean> {
  const chans = channel === "ALL" ? ["ALL"] : ["ALL", channel];
  return !!(await db.first(`SELECT 1 FROM suppressions WHERE company_id = ? AND active = 1 AND channel IN (${chans.map(() => "?").join(",")}) LIMIT 1`, companyId, ...chans));
}

function taskChannelToSuppression(ch: string): "PHONE" | "EMAIL" | "ALL" | null {
  if (ch === "PHONE") return "PHONE";
  if (ch === "EMAIL") return "EMAIL";
  if (ch === "MEETING") return "ALL";
  return null;
}

// ---------------------------------------------------------------- Opportunités
crmRoutes.get("/opportunities", async (c) => {
  const q = query(
    c,
    schemas.PaginationQuery.extend({
      stage: z.enum(["NEW", "TO_REVIEW", "READY", "CONTACTED", "INTERESTED", "DEMO_PLANNED", "DEMO_PRESENTED", "QUOTE_SENT", "WON", "LOST", "ON_HOLD"]).optional(),
      open: z.enum(["yes", "no"]).optional(),
      companyId: z.string().max(64).optional(),
      scope: z.enum(["all", "real", "demo"]).default("all"),
    }),
  );
  const db = c.get("db");
  const where = ["c.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (q.stage) {
    where.push("o.stage = ?");
    params.push(q.stage);
  }
  if (q.open) where.push(q.open === "yes" ? "o.stage NOT IN ('WON','LOST')" : "o.stage IN ('WON','LOST')");
  if (q.companyId) {
    where.push("o.company_id = ?");
    params.push(q.companyId);
  }
  if (q.scope !== "all") where.push(q.scope === "demo" ? "c.is_demo = 1" : "c.is_demo = 0");
  const cur = decodeCursor(q.cursor);
  if (cur) {
    where.push("(o.updated_at < ? OR (o.updated_at = ? AND o.id < ?))");
    params.push(cur[0], cur[0], cur[1]);
  }
  const rows = await db.all<Record<string, unknown>>(
    `SELECT o.*, c.legal_name, c.trade_name, c.municipality, c.priority, c.score_current, c.score_provisional, c.is_demo,
       (SELECT MIN(t.due_at) FROM tasks t WHERE t.company_id = c.id AND t.status = 'OPEN') AS next_due_at
     FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE ${where.join(" AND ")}
     ORDER BY o.updated_at DESC, o.id DESC LIMIT ?`,
    ...params,
    q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return c.json({ data: page, meta: { nextCursor: rows.length > q.limit && last ? encodeCursor([last.updated_at, last.id]) : null } });
});

crmRoutes.post("/opportunities", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const input = await body(c, schemas.OpportunityCreate);
  const company = await db.first("SELECT id FROM companies WHERE id = ? AND deleted_at IS NULL", input.companyId);
  if (!company) throw notFound("Entreprise");
  if (await activeSuppression(db, input.companyId, "ALL")) throw forbidden("SUPPRESSED", "Entreprise exclue : aucune démarche de vente possible.");
  const existing = await db.first<{ id: string }>("SELECT id FROM opportunities WHERE company_id = ? AND stage NOT IN ('WON','LOST')", input.companyId);
  if (existing) throw conflict("OPEN_OPPORTUNITY_EXISTS", "Une opportunité active existe déjà pour cette entreprise.", { opportunityId: existing.id });
  const id = newId("opp");
  const ts = nowIso();
  await db.batch([
    db.prepare("INSERT INTO opportunities (id, company_id, stage, assigned_user_id, version, created_at, updated_at) VALUES (?, ?, 'NEW', ?, 1, ?, ?)", id, input.companyId, user.id, ts, ts),
    db.prepare("INSERT INTO opportunity_events (id, opportunity_id, actor_id, from_stage, to_stage, note, created_at) VALUES (?, ?, ?, NULL, 'NEW', ?, ?)", newId("evt"), id, user.id, input.note ?? null, ts),
    auditStmt(db, user.id, "opportunity.create", "opportunity", id, {}, c.get("requestId")),
  ]);
  return c.json({ data: { id, stage: "NEW", version: 1 } }, 201);
});

crmRoutes.patch("/opportunities/:id", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.OpportunityPatch);
  const opp = await db.first<Record<string, unknown> & { stage: Stage; version: number; company_id: string; first_contacted_at: string | null; first_response_at: string | null; monthly_cents: number | null }>(
    "SELECT * FROM opportunities WHERE id = ?",
    id,
  );
  if (!opp) throw notFound("Opportunité");
  if (opp.version !== input.version) throw conflict("VERSION_CONFLICT", "L'opportunité a été modifiée ailleurs. Rechargez.", { currentVersion: opp.version, currentStage: opp.stage });
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    params.push(v ?? null);
  };
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [];
  if (input.stage && input.stage !== opp.stage) {
    let snapshot: Record<string, unknown> | null = null;
    let oneTime = input.oneTimeCents;
    let monthly = input.monthlyCents;
    if (input.stage === "WON") {
      if (!input.offerId) throw badRequest("WON_FIELDS_REQUIRED", "Offre requise pour « Gagné ».");
      const offer = await db.first<Record<string, unknown> & { one_time_cents: number; monthly_cents: number }>("SELECT * FROM offers WHERE id = ?", input.offerId);
      if (!offer) throw notFound("Offre");
      // Instantané immuable de l'offre au moment de la signature.
      snapshot = { offerId: offer.id, code: offer.code, name: offer.name, description: offer.description, oneTimeCents: offer.one_time_cents, setupFeeCents: offer.setup_fee_cents, monthlyCents: offer.monthly_cents, currency: offer.currency, version: offer.version, taxesIncluded: offer.taxes_included === 1, capturedAt: ts };
      oneTime ??= offer.one_time_cents;
      monthly ??= offer.monthly_cents;
    }
    const check = checkTransition({
      from: opp.stage,
      to: input.stage,
      reopen: input.reopen,
      lossReason: input.lossReason,
      won: { offerSnapshot: snapshot, oneTimeCents: oneTime, paymentMode: input.paymentMode, signedAt: input.signedAt },
    });
    if (!check.ok) throw badRequest(check.code, check.message);
    if (CONTACTED_OR_LATER.includes(input.stage) && input.stage !== "WON" && (await activeSuppression(db, opp.company_id, "ALL"))) {
      throw forbidden("SUPPRESSED", "Entreprise exclue : la sollicitation est bloquée.");
    }
    if (input.reopen && opp.stage === "LOST") {
      if (await activeSuppression(db, opp.company_id, "ALL")) throw forbidden("SUPPRESSED", "Entreprise exclue : réouverture impossible.");
      const other = await db.first("SELECT 1 FROM opportunities WHERE company_id = ? AND stage NOT IN ('WON','LOST') AND id != ?", opp.company_id, id);
      if (other) throw conflict("OPEN_OPPORTUNITY_EXISTS", "Une autre opportunité active existe.");
    }
    set("stage", input.stage);
    if (input.stage === "LOST") set("loss_reason", input.lossReason);
    if (input.reopen) set("loss_reason", null);
    if (input.stage === "WON") {
      set("offer_snapshot_json", JSON.stringify(snapshot));
      set("one_time_cents", oneTime);
      set("monthly_cents", monthly);
      set("payment_mode", input.paymentMode);
      set("signed_at", input.signedAt);
      set("subscription_start", input.subscriptionStart !== undefined ? input.subscriptionStart : monthly ? input.signedAt : null);
      set("subscription_end", input.subscriptionEnd ?? null);
    }
    if (CONTACTED_OR_LATER.includes(input.stage) && !opp.first_contacted_at) set("first_contacted_at", ts);
    if (["INTERESTED", "DEMO_PLANNED", "DEMO_PRESENTED", "QUOTE_SENT", "WON"].includes(input.stage) && !opp.first_response_at) set("first_response_at", ts);
    stmts.push(
      db.prepare("INSERT INTO opportunity_events (id, opportunity_id, actor_id, from_stage, to_stage, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", newId("evt"), id, user.id, opp.stage, input.stage, input.note ?? input.lossReason ?? null, ts),
      db.prepare(
        "INSERT INTO activities (id, company_id, opportunity_id, actor_id, type, direction, result, note, occurred_at, created_at) VALUES (?, ?, ?, ?, 'STATUS', 'INTERNAL', NULL, ?, ?, ?)",
        newId("act"),
        opp.company_id,
        id,
        user.id,
        `${opp.stage} → ${input.stage}${input.note ? ` : ${input.note}` : ""}`.slice(0, 2000),
        ts,
        ts,
      ),
    );
    if (input.stage === "WON" || input.stage === "LOST") {
      // Un client remporté ou un dossier perdu sort de la file : relances annulées.
      stmts.push(db.prepare("UPDATE tasks SET status = 'CANCELLED', cancel_reason = ?, updated_at = ?, version = version + 1 WHERE opportunity_id = ? AND status = 'OPEN' AND followup_index IS NOT NULL", `Opportunité ${input.stage}`, ts, id));
    }
  } else if (input.stage === undefined) {
    // Modifications hors transition (montants de suivi d'abonnement, démo, brief).
    if (opp.stage === "WON") {
      if (input.subscriptionStart !== undefined) set("subscription_start", input.subscriptionStart);
      if (input.subscriptionEnd !== undefined) set("subscription_end", input.subscriptionEnd);
    } else if (input.oneTimeCents !== undefined || input.monthlyCents !== undefined) {
      if (input.oneTimeCents !== undefined) set("one_time_cents", input.oneTimeCents);
      if (input.monthlyCents !== undefined) set("monthly_cents", input.monthlyCents);
    }
  }
  if (input.demoUrl !== undefined) {
    if (input.demoUrl && !/^https:\/\//.test(input.demoUrl)) throw badRequest("DEMO_URL_INVALID", "Le lien de démo privé doit être en HTTPS.");
    set("demo_url", input.demoUrl);
  }
  if (input.brief !== undefined) set("brief", input.brief);
  if (sets.length === 0) throw badRequest("NOTHING_TO_UPDATE", "Aucune modification.");
  const res = await db.batch([
    db.prepare(`UPDATE opportunities SET ${sets.join(", ")}, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`, ...params, ts, id, input.version),
    ...stmts,
    auditStmt(db, user.id, "opportunity.update", "opportunity", id, { from: opp.stage, to: input.stage ?? opp.stage }, c.get("requestId")),
  ]);
  if (res[0]!.meta.changes !== 1) throw conflict("VERSION_CONFLICT", "Modification concurrente détectée.");
  const updated = await db.first("SELECT * FROM opportunities WHERE id = ?", id);
  return c.json({ data: updated });
});

// ---------------------------------------------------------------- Activités
crmRoutes.get("/activities", async (c) => {
  const q = query(c, schemas.PaginationQuery.extend({ companyId: z.string().max(64).optional() }));
  const db = c.get("db");
  const where = ["1=1"];
  const params: unknown[] = [];
  if (q.companyId) {
    where.push("a.company_id = ?");
    params.push(q.companyId);
  }
  const cur = decodeCursor(q.cursor);
  if (cur) {
    where.push("(a.occurred_at < ? OR (a.occurred_at = ? AND a.id < ?))");
    params.push(cur[0], cur[0], cur[1]);
  }
  const rows = await db.all<Record<string, unknown>>(
    `SELECT a.*, c.legal_name, c.trade_name FROM activities a JOIN companies c ON c.id = a.company_id WHERE ${where.join(" AND ")} ORDER BY a.occurred_at DESC, a.id DESC LIMIT ?`,
    ...params,
    q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return c.json({ data: page, meta: { nextCursor: rows.length > q.limit && last ? encodeCursor([last.occurred_at, last.id]) : null } });
});

const ACTIVITY_CHANNEL: Record<string, "PHONE" | "EMAIL" | "ALL" | null> = { CALL: "PHONE", EMAIL_MANUAL: "EMAIL", MEETING: "ALL", DEMO: "ALL", PROPOSAL: "ALL", NOTE: null, STATUS: null, INBOUND: null };

crmRoutes.post("/activities", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const input = await body(c, schemas.ActivityCreate.extend({ nextTask: schemas.ActivityCreate.shape.nextTask.unwrap().extend({ followUp: z.boolean().default(false) }).optional() }));
  const company = await db.first<{ id: string }>("SELECT id FROM companies WHERE id = ? AND deleted_at IS NULL", input.companyId);
  if (!company) throw notFound("Entreprise");
  const settings = await loadSettings(db, c.env);
  const channel = ACTIVITY_CHANNEL[input.type] ?? null;
  const outbound = input.direction === "OUTBOUND" && channel !== null;
  if (outbound && (await activeSuppression(db, input.companyId, channel))) {
    throw forbidden("SUPPRESSED", "Ce canal est exclu pour ce prospect : action bloquée.");
  }
  if (outbound && channel === "EMAIL") {
    const el = await channelEligibility(db, settings, input.companyId);
    if (!el.email.allowed) throw forbidden("CHANNEL_NOT_ALLOWED", "Courriel de prospection non admissible.", { reasons: el.email.reasons });
  }
  const ts = nowIso();
  const occurredAt = input.occurredAt ?? ts;
  let opp = await db.first<{ id: string; stage: Stage; version: number; first_contacted_at: string | null; first_response_at: string | null }>(
    "SELECT id, stage, version, first_contacted_at, first_response_at FROM opportunities WHERE company_id = ? AND stage NOT IN ('WON','LOST')",
    input.companyId,
  );
  if (input.opportunityId && opp && opp.id !== input.opportunityId) throw badRequest("OPPORTUNITY_MISMATCH", "Opportunité non active pour cette entreprise.");
  const stmts: D1PreparedStatement[] = [];
  const contactAttempt = outbound && ["CALL", "EMAIL_MANUAL", "MEETING", "DEMO"].includes(input.type);
  if (contactAttempt && !opp) {
    const oid = newId("opp");
    stmts.push(
      db.prepare("INSERT INTO opportunities (id, company_id, stage, assigned_user_id, first_contacted_at, version, created_at, updated_at) VALUES (?, ?, 'CONTACTED', ?, ?, 1, ?, ?)", oid, input.companyId, user.id, occurredAt, ts, ts),
      db.prepare("INSERT INTO opportunity_events (id, opportunity_id, actor_id, from_stage, to_stage, note, created_at) VALUES (?, ?, ?, NULL, 'CONTACTED', 'Premier contact enregistré', ?)", newId("evt"), oid, user.id, ts),
    );
    opp = { id: oid, stage: "CONTACTED", version: 1, first_contacted_at: occurredAt, first_response_at: null };
  } else if (contactAttempt && opp && OPEN_EARLY.includes(opp.stage)) {
    stmts.push(
      db.prepare("UPDATE opportunities SET stage = 'CONTACTED', first_contacted_at = COALESCE(first_contacted_at, ?), version = version + 1, updated_at = ? WHERE id = ?", occurredAt, ts, opp.id),
      db.prepare("INSERT INTO opportunity_events (id, opportunity_id, actor_id, from_stage, to_stage, note, created_at) VALUES (?, ?, ?, ?, 'CONTACTED', 'Contact enregistré', ?)", newId("evt"), opp.id, user.id, opp.stage, ts),
    );
  }
  const responded = input.direction === "INBOUND" || (input.result && ["CALLBACK", "INTERESTED", "REFUSED", "EXCLUSION"].includes(input.result));
  if (opp && responded && !opp.first_response_at) stmts.push(db.prepare("UPDATE opportunities SET first_response_at = ?, updated_at = ? WHERE id = ?", occurredAt, ts, opp.id));
  const actId = newId("act");
  stmts.push(
    db.prepare(
      "INSERT INTO activities (id, company_id, opportunity_id, actor_id, type, direction, result, note, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      actId,
      input.companyId,
      opp?.id ?? null,
      user.id,
      input.type,
      input.direction,
      input.result ?? null,
      input.note ?? null,
      occurredAt,
      ts,
    ),
  );
  const refusal = input.result === "EXCLUSION" || input.result === "REFUSED";
  if (input.nextTask && !refusal) {
    await assertTaskAllowed(db, settings, input.companyId, input.nextTask.channel, input.nextTask.followUp ? opp?.id ?? null : null);
    const followIdx = input.nextTask.followUp ? await nextFollowupIndex(db, input.companyId) : null;
    stmts.push(
      db.prepare(
        "INSERT INTO tasks (id, company_id, opportunity_id, owner_id, title, channel, due_at, status, priority, followup_index, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', 'NORMAL', ?, 1, ?, ?)",
        newId("tsk"),
        input.companyId,
        opp?.id ?? null,
        user.id,
        input.nextTask.title,
        input.nextTask.channel,
        input.nextTask.dueAt,
        followIdx,
        ts,
        ts,
      ),
    );
  }
  await db.batch(stmts);
  // Refus explicite → canal bloqué immédiatement ; demande d'exclusion → blocage global.
  if (input.result === "EXCLUSION") await applySuppression(db, c.env, { companyId: input.companyId, channel: "ALL", reason: input.note || "Demande de ne plus être contacté", actorId: user.id, requestId: c.get("requestId") });
  else if (input.result === "REFUSED") {
    const ch = channel === "EMAIL" ? "EMAIL" : channel === "PHONE" ? "PHONE" : "ALL";
    await applySuppression(db, c.env, { companyId: input.companyId, channel: ch, reason: input.note || "Refus explicite", actorId: user.id, requestId: c.get("requestId") });
  }
  return c.json({ data: { id: actId, opportunityId: opp?.id ?? null } }, 201);
});

async function nextFollowupIndex(db: Db, companyId: string): Promise<number> {
  const r = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM tasks WHERE company_id = ? AND followup_index IS NOT NULL AND status != 'CANCELLED'", companyId);
  return (r?.n ?? 0) + 1;
}

async function assertTaskAllowed(db: Db, settings: Settings, companyId: string, channel: string, followUpOppId: string | null) {
  const sup = taskChannelToSuppression(channel);
  if (sup && (await activeSuppression(db, companyId, sup))) throw forbidden("SUPPRESSED", "Canal exclu pour ce prospect : tâche refusée.");
  if (followUpOppId !== null || channel === "EMAIL") {
    const el = await channelEligibility(db, settings, companyId);
    if (channel === "EMAIL" && !el.email.allowed) throw forbidden("CHANNEL_NOT_ALLOWED", "Relance par courriel non admissible.", { reasons: el.email.reasons });
    if (channel === "PHONE" && followUpOppId !== null && !el.phone.allowed) throw forbidden("CHANNEL_NOT_ALLOWED", "Relance téléphonique non admissible.", { reasons: el.phone.reasons });
  }
  if (followUpOppId !== null) {
    const n = await nextFollowupIndex(db, companyId);
    if (n > settings.compliance.maxFollowUps) throw badRequest("FOLLOWUP_LIMIT", `Maximum de ${settings.compliance.maxFollowUps} relances atteint.`);
  }
}

// ---------------------------------------------------------------- Tâches
crmRoutes.get("/tasks", async (c) => {
  const q = query(c, schemas.TaskListQuery);
  const db = c.get("db");
  const now = nowIso();
  const where = ["1=1"];
  const params: unknown[] = [];
  if (q.status) {
    where.push("t.status = ?");
    params.push(q.status);
  }
  if (q.companyId) {
    where.push("t.company_id = ?");
    params.push(q.companyId);
  }
  if (q.due === "overdue") {
    where.push("t.status = 'OPEN' AND t.due_at < ?");
    params.push(now);
  } else if (q.due === "today") {
    const end = torontoDayStartUtc(shiftDay(torontoDay(now), 1));
    where.push("t.status = 'OPEN' AND t.due_at < ?");
    params.push(end);
  } else if (q.due === "week") {
    where.push("t.status = 'OPEN' AND t.due_at < ?");
    params.push(addDays(now, 7));
  }
  const cur = decodeCursor(q.cursor);
  if (cur) {
    where.push("(t.due_at > ? OR (t.due_at = ? AND t.id > ?))");
    params.push(cur[0], cur[0], cur[1]);
  }
  const rows = await db.all<Record<string, unknown>>(
    `SELECT t.*, c.legal_name, c.trade_name, c.is_demo, (t.status = 'OPEN' AND t.due_at < ?) AS overdue
     FROM tasks t LEFT JOIN companies c ON c.id = t.company_id WHERE ${where.join(" AND ")} ORDER BY t.due_at ASC, t.id ASC LIMIT ?`,
    now,
    ...params,
    q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return c.json({ data: page, meta: { nextCursor: rows.length > q.limit && last ? encodeCursor([last.due_at, last.id]) : null } });
});

crmRoutes.post("/tasks", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const input = await body(c, schemas.TaskCreate);
  let oppId = input.opportunityId ?? null;
  if (input.companyId) {
    const company = await db.first("SELECT id FROM companies WHERE id = ? AND deleted_at IS NULL", input.companyId);
    if (!company) throw notFound("Entreprise");
    const settings = await loadSettings(db, c.env);
    await assertTaskAllowed(db, settings, input.companyId, input.channel, null);
    if (!oppId) oppId = (await db.first<{ id: string }>("SELECT id FROM opportunities WHERE company_id = ? AND stage NOT IN ('WON','LOST')", input.companyId))?.id ?? null;
  }
  const id = newId("tsk");
  const ts = nowIso();
  await db.run(
    "INSERT INTO tasks (id, company_id, opportunity_id, owner_id, title, channel, due_at, status, priority, reminder_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, 1, ?, ?)",
    id,
    input.companyId ?? null,
    oppId,
    user.id,
    input.title,
    input.channel,
    input.dueAt,
    input.priority,
    input.reminderAt ?? null,
    ts,
    ts,
  );
  return c.json({ data: { id, version: 1 } }, 201);
});

crmRoutes.patch("/tasks/:id", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.TaskPatch);
  const t = await db.first<{ status: string; version: number; company_id: string | null; channel: string }>("SELECT status, version, company_id, channel FROM tasks WHERE id = ?", id);
  if (!t) throw notFound("Tâche");
  if (t.version !== input.version) throw conflict("VERSION_CONFLICT", "La tâche a été modifiée ailleurs.", { currentVersion: t.version });
  const ts = nowIso();
  let sql: string;
  const params: unknown[] = [];
  switch (input.action) {
    case "COMPLETE":
      if (t.status !== "OPEN") throw badRequest("TASK_NOT_OPEN", "Tâche déjà fermée.");
      sql = "status = 'DONE', completed_at = ?";
      params.push(ts);
      break;
    case "POSTPONE":
      if (t.status !== "OPEN") throw badRequest("TASK_NOT_OPEN", "Tâche déjà fermée.");
      if (!input.dueAt) throw badRequest("DUE_REQUIRED", "Nouvelle échéance requise.");
      sql = "due_at = ?";
      params.push(input.dueAt);
      break;
    case "CANCEL":
      if (t.status !== "OPEN") throw badRequest("TASK_NOT_OPEN", "Tâche déjà fermée.");
      sql = "status = 'CANCELLED', cancel_reason = ?";
      params.push(input.reason ?? "Annulée");
      break;
    case "REOPEN": {
      if (t.status === "OPEN") throw badRequest("TASK_OPEN", "Tâche déjà ouverte.");
      const sup = taskChannelToSuppression(t.channel);
      if (t.company_id && sup && (await activeSuppression(db, t.company_id, sup))) throw forbidden("SUPPRESSED", "Canal exclu : réouverture refusée.");
      sql = "status = 'OPEN', completed_at = NULL, cancel_reason = NULL";
      break;
    }
  }
  const res = await db.batch([
    db.prepare(`UPDATE tasks SET ${sql}, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`, ...params, ts, id, input.version),
    auditStmt(db, user.id, `task.${input.action.toLowerCase()}`, "task", id, {}, c.get("requestId")),
  ]);
  if (res[0]!.meta.changes !== 1) throw conflict("VERSION_CONFLICT", "Modification concurrente détectée.");
  return c.json({ data: await db.first("SELECT * FROM tasks WHERE id = ?", id) });
});

