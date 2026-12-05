/** Catalogue d'offres (configurables, versionnées) et propositions (soumissions). */
import { Hono } from "hono";
import { nowIso, schemas } from "@rwp/shared";
import { z } from "zod";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { body, query } from "../lib/validate.js";
import { requireAdmin } from "../security/auth.js";
import type { AppBindings } from "../types.js";
import { auditStmt } from "../services/audit-log.js";

export const offersRoutes = new Hono<AppBindings>();

offersRoutes.get("/offers", async (c) => {
  const rows = await c.get("db").all("SELECT * FROM offers ORDER BY active DESC, one_time_cents ASC");
  return c.json({ data: rows });
});

offersRoutes.post("/offers", requireAdmin, async (c) => {
  const db = c.get("db");
  const input = await body(c, schemas.OfferCreate);
  const id = newId("off");
  const ts = nowIso();
  await db.batch([
    db.prepare(
      "INSERT INTO offers (id, code, name, description, one_time_cents, setup_fee_cents, monthly_cents, currency, taxes_included, active, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'CAD', 0, ?, 1, ?, ?)",
      id,
      input.code,
      input.name,
      input.description ?? null,
      input.oneTimeCents,
      input.setupFeeCents ?? null,
      input.monthlyCents,
      input.active,
      ts,
      ts,
    ),
    auditStmt(db, c.get("user").id, "offer.create", "offer", id, { code: input.code }, c.get("requestId")),
  ]);
  return c.json({ data: { id } }, 201);
});

/** Toute modification incrémente la version ; les opportunités signées gardent leur instantané. */
offersRoutes.patch("/offers/:id", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const input = await body(c, schemas.OfferPatch);
  const cur = await db.first<{ version: number }>("SELECT version FROM offers WHERE id = ?", id);
  if (!cur) throw notFound("Offre");
  if (cur.version !== input.version) throw conflict("VERSION_CONFLICT", "Offre modifiée ailleurs.");
  const map: Record<string, string> = { code: "code", name: "name", description: "description", oneTimeCents: "one_time_cents", setupFeeCents: "setup_fee_cents", monthlyCents: "monthly_cents", active: "active" };
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      params.push(typeof v === "boolean" ? (v ? 1 : 0) : v);
    }
  }
  if (!sets.length) throw badRequest("NOTHING_TO_UPDATE", "Aucune modification.");
  const res = await db.batch([
    db.prepare(`UPDATE offers SET ${sets.join(", ")}, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`, ...params, nowIso(), id, input.version),
    auditStmt(db, c.get("user").id, "offer.update", "offer", id, { fields: Object.keys(input) }, c.get("requestId")),
  ]);
  if (res[0]!.meta.changes !== 1) throw conflict("VERSION_CONFLICT", "Modification concurrente.");
  return c.json({ data: await db.first("SELECT * FROM offers WHERE id = ?", id) });
});

offersRoutes.get("/proposals", async (c) => {
  const q = query(c, z.object({ opportunityId: z.string().max(64).optional(), status: z.string().max(20).optional() }));
  const where = ["1=1"];
  const params: unknown[] = [];
  if (q.opportunityId) {
    where.push("p.opportunity_id = ?");
    params.push(q.opportunityId);
  }
  if (q.status) {
    where.push("p.status = ?");
    params.push(q.status);
  }
  const rows = await c.get("db").all(
    `SELECT p.*, o.company_id, c.legal_name, c.trade_name, c.is_demo FROM proposals p JOIN opportunities o ON o.id = p.opportunity_id JOIN companies c ON c.id = o.company_id
     WHERE ${where.join(" AND ")} ORDER BY p.created_at DESC LIMIT 200`,
    ...params,
  );
  return c.json({ data: rows });
});

offersRoutes.post("/proposals", async (c) => {
  const db = c.get("db");
  const input = await body(c, schemas.ProposalCreate);
  const existing = await db.first<{ id: string }>("SELECT id FROM proposals WHERE idempotency_key = ?", input.idempotencyKey);
  if (existing) return c.json({ data: { id: existing.id, idempotent: true } });
  const opp = await db.first<{ id: string; stage: string }>("SELECT id, stage FROM opportunities WHERE id = ?", input.opportunityId);
  if (!opp) throw notFound("Opportunité");
  if (opp.stage === "WON" || opp.stage === "LOST") throw badRequest("OPPORTUNITY_CLOSED", "Opportunité fermée.");
  const offer = await db.first<Record<string, unknown> & { one_time_cents: number; monthly_cents: number; active: number }>("SELECT * FROM offers WHERE id = ?", input.offerId);
  if (!offer) throw notFound("Offre");
  if (!offer.active) throw badRequest("OFFER_INACTIVE", "Offre inactive.");
  if (input.demoUrl && !/^https:\/\//.test(input.demoUrl)) throw badRequest("DEMO_URL_INVALID", "Lien de démo privé HTTPS requis.");
  const ts = nowIso();
  const id = newId("prp");
  const oneTime = input.oneTimeCents ?? offer.one_time_cents;
  if (input.discountCents > oneTime) throw badRequest("DISCOUNT_TOO_HIGH", "Remise supérieure au montant.");
  const snapshot = { offerId: offer.id, code: offer.code, name: offer.name, description: offer.description, oneTimeCents: offer.one_time_cents, monthlyCents: offer.monthly_cents, version: offer.version, capturedAt: ts };
  await db.batch([
    db.prepare(
      `INSERT INTO proposals (id, opportunity_id, offer_id, offer_snapshot_json, one_time_cents, monthly_cents, discount_cents, duration_months, status, sent_at, expires_at, demo_url, notes, idempotency_key, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      id,
      input.opportunityId,
      input.offerId,
      JSON.stringify(snapshot),
      oneTime,
      input.monthlyCents ?? offer.monthly_cents,
      input.discountCents,
      input.durationMonths ?? null,
      input.status,
      input.status === "SENT" ? (input.sentAt ?? ts) : null,
      input.expiresAt ?? null,
      input.demoUrl ?? null,
      input.notes ?? null,
      input.idempotencyKey,
      ts,
      ts,
    ),
    db.prepare(
      "INSERT INTO activities (id, company_id, opportunity_id, actor_id, type, direction, result, note, occurred_at, created_at) SELECT ?, company_id, id, ?, 'PROPOSAL', 'INTERNAL', NULL, ?, ?, ? FROM opportunities WHERE id = ?",
      newId("act"),
      c.get("user").id,
      `Proposition ${String(offer.name)} (${input.status === "SENT" ? "envoyée manuellement" : "brouillon"})`,
      ts,
      ts,
      input.opportunityId,
    ),
  ]);
  return c.json({ data: { id } }, 201);
});

offersRoutes.patch("/proposals/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const input = await body(c, schemas.ProposalPatch);
  const p = await db.first<{ version: number; status: string }>("SELECT version, status FROM proposals WHERE id = ?", id);
  if (!p) throw notFound("Proposition");
  if (p.version !== input.version) throw conflict("VERSION_CONFLICT", "Proposition modifiée ailleurs.");
  const sets: string[] = [];
  const params: unknown[] = [];
  const ts = nowIso();
  if (input.status) {
    sets.push("status = ?");
    params.push(input.status);
    if (input.status === "SENT" && p.status !== "SENT") {
      sets.push("sent_at = COALESCE(?, sent_at, ?)");
      params.push(input.sentAt ?? null, ts);
    }
    if (["ACCEPTED", "REFUSED", "EXPIRED"].includes(input.status)) {
      sets.push("decided_at = ?");
      params.push(ts);
    }
  }
  if (input.expiresAt !== undefined) {
    sets.push("expires_at = ?");
    params.push(input.expiresAt);
  }
  if (input.notes !== undefined) {
    sets.push("notes = ?");
    params.push(input.notes);
  }
  if (!sets.length) throw badRequest("NOTHING_TO_UPDATE", "Aucune modification.");
  const r = await db.run(`UPDATE proposals SET ${sets.join(", ")}, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`, ...params, ts, id, input.version);
  if (r.meta.changes !== 1) throw conflict("VERSION_CONFLICT", "Modification concurrente.");
  return c.json({ data: await db.first("SELECT * FROM proposals WHERE id = ?", id) });
});
