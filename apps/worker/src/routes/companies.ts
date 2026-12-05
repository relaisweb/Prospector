/** Prospects (entreprises) : recherche, fiche, preuves, domaines, contacts, consentements, exclusions. */
import { Hono } from "hono";
import {
  buildCallScript,
  buildEmailDraft,
  companyNameKey,
  computeMatch,
  effectivePermissionStatus,
  escapeLike,
  isNonOfficialHost,
  isSocialHost,
  normalizeEmail,
  normalizeNeq,
  normalizePhone,
  normalizeRbq,
  normalizeSiteUrl,
  normalizeText,
  nowIso,
  postalPrefix,
  registrableHost,
  schemas,
  searchKey,
} from "@rwp/shared";
import { decodeCursor, encodeCursor, json, type Db } from "../db/index.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { body, query } from "../lib/validate.js";
import { requireAdmin } from "../security/auth.js";
import type { AppBindings } from "../types.js";
import { auditStmt } from "../services/audit-log.js";
import { channelEligibility, queueEligibility } from "../services/eligibility.js";
import { recalculate } from "../services/scoring.js";
import { loadSettings } from "../services/settings.js";
import { applySuppression, isContactValueSuppressed, suppressedChannelsForExternalIds } from "../services/suppression.js";

export const companiesRoutes = new Hono<AppBindings>();

const GENERIC_EMAIL_LOCALS = /^(info|contact|admin|administration|bureau|office|reception|accueil|ventes?|sales|soumissions?|estimations?|devis|service|services|support|hello|bonjour|courrier|mail|commandes?|projets?|construction|renovation|entreprise|general|gestion|facturation|comptabilite)([._-]?[a-z0-9]+)?$/;

async function getCompany(db: Db, id: string) {
  const c = await db.first<Record<string, unknown> & { id: string; version: number }>("SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL", id);
  if (!c) throw notFound("Entreprise");
  return c;
}

// ---------------------------------------------------------------- Liste
companiesRoutes.get("/companies", async (c) => {
  const q = query(c, schemas.CompanyListQuery);
  const db = c.get("db");
  const where: string[] = ["c.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (q.q) {
    const digits = q.q.replace(/\D/g, "");
    const like = `%${escapeLike(searchKey(q.q))}%`;
    if (digits.length >= 4 && /^[\d\s\-]+$/.test(q.q)) {
      where.push("EXISTS (SELECT 1 FROM external_ids e WHERE e.company_id = c.id AND e.value_normalized LIKE ? ESCAPE '\\')");
      params.push(`${escapeLike(digits)}%`);
    } else {
      where.push("c.search_name LIKE ? ESCAPE '\\'");
      params.push(like);
    }
  }
  if (q.municipality) {
    where.push("c.municipality_search = ?");
    params.push(searchKey(q.municipality));
  }
  if (q.region) {
    where.push("c.region = ?");
    params.push(q.region);
  }
  if (q.trade) {
    where.push("c.primary_trade = ?");
    params.push(q.trade);
  }
  if (q.origin) {
    where.push("c.origin = ?");
    params.push(q.origin);
  }
  if (q.webStatus) {
    where.push("c.web_status = ?");
    params.push(q.webStatus);
  }
  if (q.priority) {
    where.push("c.priority = ?");
    params.push(q.priority);
  }
  if (q.confidence) {
    where.push("c.web_confidence = ?");
    params.push(q.confidence);
  }
  if (q.scope !== "all") where.push(q.scope === "demo" ? "c.is_demo = 1" : "c.is_demo = 0");
  if (q.excluded) where.push(`${q.excluded === "yes" ? "" : "NOT "}EXISTS (SELECT 1 FROM suppressions s WHERE s.company_id = c.id AND s.active = 1 AND s.channel = 'ALL')`);
  if (q.review) where.push(`${q.review === "yes" ? "" : "NOT "}(c.review_required = 1 OR EXISTS (SELECT 1 FROM review_items r WHERE r.company_id = c.id AND r.status = 'OPEN'))`);
  if (q.stage) {
    where.push("(SELECT o.stage FROM opportunities o WHERE o.company_id = c.id ORDER BY o.updated_at DESC, o.id DESC LIMIT 1) = ?");
    params.push(q.stage);
  }
  const cur = decodeCursor(q.cursor);
  let order: string;
  if (q.sort === "score") {
    order = "COALESCE(c.score_current, -1) DESC, c.id ASC";
    if (cur) {
      where.push("(COALESCE(c.score_current, -1) < ? OR (COALESCE(c.score_current, -1) = ? AND c.id > ?))");
      params.push(cur[0], cur[0], cur[1]);
    }
  } else if (q.sort === "created") {
    order = "c.created_at DESC, c.id DESC";
    if (cur) {
      where.push("(c.created_at < ? OR (c.created_at = ? AND c.id < ?))");
      params.push(cur[0], cur[0], cur[1]);
    }
  } else {
    order = "c.search_name ASC, c.id ASC";
    if (cur) {
      where.push("(c.search_name > ? OR (c.search_name = ? AND c.id > ?))");
      params.push(cur[0], cur[0], cur[1]);
    }
  }
  const rows = await db.all<Record<string, unknown>>(
    `SELECT c.id, c.legal_name, c.trade_name, c.search_name, c.municipality, c.region, c.primary_trade, c.web_status, c.web_status_validated,
            c.web_confidence, c.web_checked_at, c.verified_at, c.score_current, c.score_provisional, c.priority, c.is_demo, c.origin, c.created_at,
            c.review_required, c.source_status,
            (SELECT l.rbq_number FROM licenses l WHERE l.company_id = c.id ORDER BY l.created_at LIMIT 1) AS rbq_number,
            (SELECT o.stage FROM opportunities o WHERE o.company_id = c.id ORDER BY o.updated_at DESC, o.id DESC LIMIT 1) AS stage,
            (SELECT MIN(t.due_at) FROM tasks t WHERE t.company_id = c.id AND t.status = 'OPEN') AS next_due_at,
            EXISTS (SELECT 1 FROM suppressions s WHERE s.company_id = c.id AND s.active = 1 AND s.channel = 'ALL') AS excluded
     FROM companies c WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`,
    ...params,
    q.limit + 1,
  );
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  let nextCursor: string | null = null;
  if (hasMore && last) {
    nextCursor =
      q.sort === "score"
        ? encodeCursor([last.score_current ?? -1, last.id])
        : q.sort === "created"
          ? encodeCursor([last.created_at, last.id])
          : encodeCursor([last.search_name, last.id]);
  }
  return c.json({ data: page, meta: { nextCursor, limit: q.limit } });
});

// ---------------------------------------------------------------- Création manuelle
companiesRoutes.post("/companies", async (c) => {
  const input = await body(c, schemas.CompanyCreate);
  const db = c.get("db");
  const user = c.get("user");
  const neq = input.neq ? normalizeNeq(input.neq) : null;
  if (input.neq && !neq) throw badRequest("NEQ_INVALID", "NEQ invalide (10 chiffres).");
  const rbq = input.rbqNumber ? normalizeRbq(input.rbqNumber) : null;
  if (input.rbqNumber && !rbq) throw badRequest("RBQ_INVALID", "Numéro de licence RBQ invalide.");
  for (const [kind, v] of [["NEQ", neq], ["RBQ", rbq]] as const) {
    if (!v) continue;
    const ex = await db.first<{ company_id: string }>("SELECT company_id FROM external_ids WHERE kind = ? AND value_normalized = ?", kind, v);
    if (ex) throw conflict("DUPLICATE_IDENTIFIER", `Une entreprise existe déjà avec ce ${kind}.`, { companyId: ex.company_id });
  }
  const nameKey = companyNameKey(input.legalName);
  const muni = input.municipality ? searchKey(input.municipality) : null;
  const dupes = await db.all<{ id: string }>(
    "SELECT id FROM companies WHERE deleted_at IS NULL AND name_key = ? AND municipality_search IS ? LIMIT 20",
    nameKey,
    muni,
  );
  if (dupes.length && !input.confirmPossibleDuplicate) {
    throw conflict("POSSIBLE_DUPLICATE", "Une entreprise au nom semblable existe dans la même municipalité. Confirmer pour créer une fiche distincte (mise en revue).", { companyIds: dupes.map((d) => d.id) });
  }
  let website: URL | null = null;
  if (input.website) {
    const u = normalizeSiteUrl(input.website);
    if (!u.ok) throw badRequest(u.code, u.reason);
    website = u.url;
  }
  const id = newId("cmp");
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO companies (id, legal_name, trade_name, search_name, name_key, municipality, municipality_search, region, postal_prefix, origin, is_demo, source_status,
        primary_trade, notes, review_required, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', 0, 'MANUAL', ?, ?, ?, ?, ?)`,
      id,
      normalizeText(input.legalName),
      input.tradeName ? normalizeText(input.tradeName) : null,
      searchKey(`${input.legalName} ${input.tradeName ?? ""}`),
      nameKey,
      input.municipality ? normalizeText(input.municipality) : null,
      muni,
      input.region ? normalizeText(input.region) : null,
      postalPrefix(input.postalCode),
      input.primaryTrade ?? null,
      input.notes ?? null,
      dupes.length ? 1 : 0,
      ts,
      ts,
    ),
  ];
  if (neq) stmts.push(db.prepare("INSERT INTO external_ids (id, company_id, kind, value_normalized, value_source, source_id, created_at) VALUES (?, ?, 'NEQ', ?, ?, 'src_manual', ?)", newId("xid"), id, neq, input.neq, ts));
  if (rbq) {
    stmts.push(db.prepare("INSERT INTO external_ids (id, company_id, kind, value_normalized, value_source, source_id, created_at) VALUES (?, ?, 'RBQ', ?, ?, 'src_manual', ?)", newId("xid"), id, rbq, input.rbqNumber, ts));
    stmts.push(
      db.prepare(
        "INSERT INTO licenses (id, company_id, rbq_number, rbq_number_source, source_status, source_label, last_seen_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'MANUAL', 'Saisie manuelle', NULL, ?, ?)",
        newId("lic"),
        id,
        rbq,
        input.rbqNumber,
        ts,
        ts,
      ),
    );
  }
  for (const d of dupes) {
    stmts.push(
      db.prepare(
        "INSERT INTO review_items (id, kind, company_id, related_company_id, detail_json, status, created_at) VALUES (?, 'MANUAL_DUPLICATE', ?, ?, ?, 'OPEN', ?)",
        newId("rev"),
        id,
        d.id,
        JSON.stringify({ reason: "Nom semblable dans la même municipalité, création confirmée manuellement." }),
        ts,
      ),
    );
  }
  if (website) {
    stmts.push(
      db.prepare(
        "INSERT INTO domains (id, company_id, normalized_url, hostname, kind, status, evidence_note, proposed_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'WEBSITE', 'TO_REVIEW', 'Saisi lors de la création', ?, ?, ?)",
        newId("dom"),
        id,
        website.toString(),
        registrableHost(website.hostname),
        user.id,
        ts,
        ts,
      ),
    );
  }
  stmts.push(auditStmt(db, user.id, "company.create", "company", id, { origin: "MANUAL" }, c.get("requestId")));
  await db.batch(stmts);
  // Liste d'exclusion : un identifiant déjà exclu reste exclu (aucune résurrection).
  const ids = [neq ? { kind: "NEQ", value: neq } : null, rbq ? { kind: "RBQ", value: rbq } : null].filter((x): x is { kind: string; value: string } => !!x);
  for (const ch of await suppressedChannelsForExternalIds(db, c.env, ids)) {
    await applySuppression(db, c.env, { companyId: id, channel: ch, reason: "Identifiant présent sur la liste d'exclusion", actorId: user.id });
  }
  const settings = await loadSettings(db, c.env);
  await recalculate(db, settings, id, user.id);
  return c.json({ data: { id, possibleDuplicates: dupes.map((d) => d.id) } }, 201);
});

// ---------------------------------------------------------------- Fiche
companiesRoutes.get("/companies/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const company = await getCompany(db, id);
  const settings = await loadSettings(db, c.env);
  const [licenses, categories, externalIds, domains, observations, contacts, permissions, suppressions, audits, score, opportunities, activities, tasks, proposals, reviews] =
    await Promise.all([
      db.all("SELECT * FROM licenses WHERE company_id = ? ORDER BY created_at", id),
      db.all("SELECT lc.* FROM license_categories lc JOIN licenses l ON l.id = lc.license_id WHERE l.company_id = ?", id),
      db.all("SELECT id, kind, value_normalized, value_source, source_id, created_at FROM external_ids WHERE company_id = ?", id),
      db.all("SELECT * FROM domains WHERE company_id = ? ORDER BY updated_at DESC", id),
      db.all("SELECT * FROM observations WHERE company_id = ? ORDER BY observed_at DESC LIMIT 200", id),
      db.all("SELECT * FROM contacts WHERE company_id = ? ORDER BY created_at", id),
      db.all<Record<string, unknown>>("SELECT * FROM contact_permissions WHERE company_id = ? ORDER BY created_at DESC", id),
      db.all("SELECT id, channel, reason, created_at, active, (normalized_value_hash IS NOT NULL) AS value_based FROM suppressions WHERE company_id = ? AND external_id_hash IS NULL ORDER BY created_at DESC", id),
      db.all("SELECT id, domain_id, method, status, started_at, ended_at, version, is_fixture, expires_at FROM audits WHERE company_id = ? ORDER BY started_at DESC LIMIT 10", id),
      db.first<{ breakdown_json: string; calculated_at: string; rules_version: number }>("SELECT breakdown_json, calculated_at, rules_version FROM score_history WHERE company_id = ? ORDER BY calculated_at DESC LIMIT 1", id),
      db.all("SELECT * FROM opportunities WHERE company_id = ? ORDER BY created_at DESC", id),
      db.all("SELECT * FROM activities WHERE company_id = ? ORDER BY occurred_at DESC LIMIT 100", id),
      db.all("SELECT * FROM tasks WHERE company_id = ? ORDER BY status = 'OPEN' DESC, due_at ASC LIMIT 100", id),
      db.all("SELECT p.* FROM proposals p JOIN opportunities o ON o.id = p.opportunity_id WHERE o.company_id = ? ORDER BY p.created_at DESC", id),
      db.all("SELECT * FROM review_items WHERE company_id = ? OR related_company_id = ? ORDER BY created_at DESC", id, id),
    ]);
  const oppIds = opportunities.map((o) => (o as { id: string }).id);
  const events = oppIds.length
    ? await db.all(`SELECT * FROM opportunity_events WHERE opportunity_id IN (${oppIds.map(() => "?").join(",")}) ORDER BY created_at DESC`, ...oppIds)
    : [];
  const latestAudit = (audits[0] as { id: string } | undefined) ?? null;
  const latestAuditDetail = latestAudit ? await db.first<{ result_json: string }>("SELECT result_json FROM audits WHERE id = ?", latestAudit.id) : null;
  const el = await channelEligibility(db, settings, id);
  const queue = await queueEligibility(db, settings, id);
  const now = nowIso();
  return c.json({
    data: {
      company,
      licenses,
      categories,
      externalIds,
      domains,
      observations,
      contacts,
      permissions: permissions.map((p) => ({ ...p, effective_status: effectivePermissionStatus({ channel: p.channel as "EMAIL", status: p.status as "VERIFIED", expiresAt: p.expires_at as string | null }, now) })),
      suppressions,
      audits,
      latestAudit: latestAuditDetail ? json(latestAuditDetail.result_json, null) : null,
      score: score ? { ...json<Record<string, unknown>>(score.breakdown_json, {}), calculatedAt: score.calculated_at } : null,
      opportunities,
      opportunityEvents: events,
      activities,
      tasks,
      proposals,
      reviews,
      eligibility: { phone: el.phone, email: el.email, queue },
      searchQueries: buildSearchQueries(company, settings.budget.searchesPerCompany),
    },
  });
});

/** Requêtes manuelles préparées (max N par entreprise) ; liens ouverts par l'utilisateur. */
export function buildSearchQueries(company: Record<string, unknown>, max: number) {
  const name = String(company.trade_name || company.legal_name || "");
  const legal = String(company.legal_name || "");
  const muni = company.municipality ? String(company.municipality) : "";
  const queries = [`"${name}" ${muni} Québec`.trim(), `"${legal}" ${muni} entrepreneur`.trim(), `"${name}" ${muni} site officiel`.trim()];
  return [...new Set(queries)].slice(0, max).map((q) => ({
    query: q,
    links: [
      { label: "DuckDuckGo", url: `https://duckduckgo.com/?q=${encodeURIComponent(q)}` },
      { label: "Bing", url: `https://www.bing.com/search?q=${encodeURIComponent(q)}` },
      { label: "Google", url: `https://www.google.com/search?q=${encodeURIComponent(q)}` },
    ],
  }));
}

// ---------------------------------------------------------------- Modification contrôlée
companiesRoutes.patch("/companies/:id", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.CompanyPatch);
  const company = await getCompany(db, id);
  if (company.version !== input.version) throw conflict("VERSION_CONFLICT", "La fiche a été modifiée par ailleurs. Rechargez-la.", { currentVersion: company.version });
  const sets: string[] = [];
  const params: unknown[] = [];
  const changed: string[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    params.push(v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v);
    changed.push(col);
  };
  if (input.tradeName !== undefined) set("trade_name", input.tradeName ? normalizeText(input.tradeName) : null);
  if (input.municipality !== undefined) {
    set("municipality", input.municipality ? normalizeText(input.municipality) : null);
    set("municipality_search", input.municipality ? searchKey(input.municipality) : null);
  }
  if (input.tradeName !== undefined) set("search_name", searchKey(`${company.legal_name as string} ${input.tradeName ?? ""}`));
  if (input.region !== undefined) set("region", input.region);
  if (input.primaryTrade !== undefined) set("primary_trade", input.primaryTrade);
  if (input.notes !== undefined) set("notes", input.notes);
  for (const [k, col] of [
    ["residentialConfirmed", "residential_confirmed"],
    ["recentProjectConfirmed", "recent_project_confirmed"],
    ["recentActivityConfirmed", "recent_activity_confirmed"],
    ["majorDefectConfirmed", "major_defect_confirmed"],
  ] as const) {
    if (input[k] !== undefined) set(col, input[k]);
  }
  if (input.licenseDoubtful !== undefined) set("license_doubtful", input.licenseDoubtful);
  if (input.verified !== undefined) {
    set("verified_at", input.verified ? nowIso() : null);
    set("verified_by", input.verified ? user.id : null);
  }
  if (input.webStatus !== undefined) {
    const validatedSite = await db.first("SELECT 1 FROM domains WHERE company_id = ? AND kind = 'WEBSITE' AND status = 'VALIDATED' LIMIT 1", id);
    if (input.webStatus === "NO_SITE_FOUND") {
      // Un site connu indisponible n'est jamais remplacé par NO_SITE_FOUND.
      if (validatedSite) throw conflict("KNOWN_SITE_EXISTS", "Un site officiel validé existe : utiliser SITE_UNREACHABLE plutôt que NO_SITE_FOUND.");
      const searched = (company.searches_done as number) > 0 || !!(await db.first("SELECT 1 FROM observations WHERE company_id = ? AND type = 'SEARCH_PERFORMED' LIMIT 1", id));
      if (input.webStatusValidated && !searched) {
        throw badRequest("SEARCH_EVIDENCE_REQUIRED", "Consigner au moins une recherche réalisée avant de valider « aucun site identifié ».");
      }
    }
    set("web_status", input.webStatus);
    set("web_checked_at", nowIso());
  }
  if (input.webStatusValidated !== undefined) set("web_status_validated", input.webStatusValidated);
  if (input.webConfidence !== undefined) set("web_confidence", input.webConfidence);
  if (input.webConfidenceReason !== undefined) set("web_confidence_reason", input.webConfidenceReason);
  if (sets.length === 0) throw badRequest("NOTHING_TO_UPDATE", "Aucune modification.");
  const ts = nowIso();
  const res = await db.batch([
    db.prepare(`UPDATE companies SET ${sets.join(", ")}, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`, ...params, ts, id, input.version),
    auditStmt(db, user.id, "company.update", "company", id, { fields: changed, reason: input.reason }, c.get("requestId")),
  ]);
  if (res[0]!.meta.changes !== 1) throw conflict("VERSION_CONFLICT", "Modification concurrente détectée.");
  if (input.webStatus || input.verified !== undefined) {
    await db.run(
      "INSERT INTO observations (id, company_id, source_id, type, value_json, method, observed_at, confidence, verification_status, verified_by, verified_at, created_at) VALUES (?, ?, 'src_manual', 'MANUAL_CORRECTION', ?, 'manual', ?, 'HIGH', 'VERIFIED', ?, ?, ?)",
      newId("obs"),
      id,
      JSON.stringify({ fields: changed, reason: input.reason, webStatus: input.webStatus ?? null }),
      ts,
      user.id,
      ts,
      ts,
    );
  }
  const settings = await loadSettings(db, c.env);
  const score = await recalculate(db, settings, id, user.id);
  return c.json({ data: { id, version: input.version + 1, score } });
});

// ---------------------------------------------------------------- Preuves manuelles
const FLAG_FOR_OBS: Record<string, string> = {
  RECENT_PROJECT: "recent_project_confirmed",
  RECENT_ACTIVITY: "recent_activity_confirmed",
  RESIDENTIAL_CLIENTELE: "residential_confirmed",
  MAJOR_SITE_DEFECT: "major_defect_confirmed",
};

companiesRoutes.post("/companies/:id/observations", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.ObservationCreate);
  await getCompany(db, id);
  let evidenceUrl: string | null = null;
  if (input.evidenceUrl) {
    const u = normalizeSiteUrl(input.evidenceUrl);
    if (!u.ok) throw badRequest(u.code, u.reason);
    evidenceUrl = u.url.toString();
  }
  const ts = nowIso();
  const obsId = newId("obs");
  const stmts = [
    db.prepare(
      `INSERT INTO observations (id, company_id, source_id, type, value_json, evidence_url, method, observed_at, confidence, verification_status, verified_by, verified_at, created_at)
       VALUES (?, ?, 'src_manual', ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
      obsId,
      id,
      input.type,
      JSON.stringify({ text: input.value }),
      evidenceUrl,
      ts,
      input.confidence,
      input.verified ? "VERIFIED" : "UNVERIFIED",
      input.verified ? user.id : null,
      input.verified ? ts : null,
      ts,
    ),
  ];
  const flag = FLAG_FOR_OBS[input.type];
  if (flag && input.verified) stmts.push(db.prepare(`UPDATE companies SET ${flag} = 1, updated_at = ?, version = version + 1 WHERE id = ?`, ts, id));
  if (input.type === "SEARCH_PERFORMED") stmts.push(db.prepare("UPDATE companies SET searches_done = searches_done + 1, web_checked_at = ?, updated_at = ? WHERE id = ?", ts, ts, id));
  stmts.push(auditStmt(db, user.id, "observation.create", "company", id, { type: input.type }, c.get("requestId")));
  await db.batch(stmts);
  const settings = await loadSettings(db, c.env);
  await recalculate(db, settings, id, user.id);
  return c.json({ data: { id: obsId } }, 201);
});

// ---------------------------------------------------------------- Domaines
companiesRoutes.post("/companies/:id/domains", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.DomainProposal);
  const company = await getCompany(db, id);
  const u = normalizeSiteUrl(input.url);
  if (!u.ok) throw badRequest(u.code, u.reason);
  const host = registrableHost(u.url.hostname);
  if (input.kind === "WEBSITE" && isNonOfficialHost(host)) {
    throw badRequest("NOT_OFFICIAL_DOMAIN", "Annuaire, réseau social ou plateforme tierce : ce n'est pas un domaine officiel. Utiliser le type « réseau social » si pertinent.");
  }
  if (input.kind === "SOCIAL" && !isSocialHost(host)) throw badRequest("NOT_SOCIAL_HOST", "Ce domaine n'est pas un réseau social reconnu.");
  if (input.action !== "PROPOSE" && user.role !== "ADMIN") throw forbidden("FORBIDDEN_ROLE", "Validation réservée à l'administrateur.");
  const match = computeMatch(input.signals);
  const ts = nowIso();
  let evidenceUrl: string | null = null;
  if (input.evidenceUrl) {
    const e = normalizeSiteUrl(input.evidenceUrl);
    if (!e.ok) throw badRequest(e.code, e.reason);
    evidenceUrl = e.url.toString();
  }
  const existing = await db.first<{ id: string; status: string }>("SELECT id, status FROM domains WHERE company_id = ? AND hostname = ?", id, host);
  const domainId = existing?.id ?? newId("dom");
  const stmts: D1PreparedStatement[] = [];
  let status: string;
  if (input.action === "VALIDATE") {
    if (match.conflicts.length) throw conflict("CONFLICT_REVIEW_REQUIRED", "Un conflit d'identité a été signalé : résoudre le conflit avant de valider.", { conflicts: match.conflicts });
    if (match.independentSignals < 2) throw badRequest("INSUFFICIENT_EVIDENCE", "Au moins deux signaux indépendants sont requis ; jamais le seul nom.");
    status = "VALIDATED";
  } else if (input.action === "REJECT") {
    status = "REJECTED";
  } else {
    status = match.decision === "STRONG_CANDIDATE" ? "CANDIDATE" : match.decision === "HUMAN_REVIEW" ? "TO_REVIEW" : "REJECTED";
  }
  if (status === "VALIDATED" && input.kind === "WEBSITE") {
    stmts.push(db.prepare("UPDATE domains SET status = 'TO_REVIEW', updated_at = ? WHERE company_id = ? AND kind = 'WEBSITE' AND status = 'VALIDATED' AND id != ?", ts, id, domainId));
  }
  stmts.push(
    db.prepare(
      `INSERT INTO domains (id, company_id, normalized_url, hostname, kind, match_score, match_breakdown_json, status, evidence_note, evidence_url, proposed_by, verified_by, verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id, hostname) DO UPDATE SET normalized_url = excluded.normalized_url, kind = excluded.kind, match_score = excluded.match_score,
         match_breakdown_json = excluded.match_breakdown_json, status = excluded.status, evidence_note = excluded.evidence_note, evidence_url = excluded.evidence_url,
         verified_by = excluded.verified_by, verified_at = excluded.verified_at, updated_at = excluded.updated_at`,
      domainId,
      id,
      u.url.toString(),
      host,
      input.kind,
      match.score,
      JSON.stringify(match),
      status,
      input.evidenceNote,
      evidenceUrl,
      user.id,
      status === "VALIDATED" ? user.id : null,
      status === "VALIDATED" ? ts : null,
      ts,
      ts,
    ),
  );
  stmts.push(
    db.prepare(
      `INSERT INTO observations (id, company_id, source_id, type, value_json, evidence_url, method, observed_at, confidence, verification_status, verified_by, verified_at, created_at)
       VALUES (?, ?, 'src_manual', 'DOMAIN_DECISION', ?, ?, 'manual-search', ?, ?, ?, ?, ?, ?)`,
      newId("obs"),
      id,
      JSON.stringify({ hostname: host, kind: input.kind, action: input.action, status, matchScore: match.score, decision: match.decision, note: input.evidenceNote }),
      evidenceUrl ?? u.url.toString(),
      ts,
      match.score >= 80 ? "HIGH" : match.score >= 50 ? "MEDIUM" : "LOW",
      status === "VALIDATED" || status === "REJECTED" ? "VERIFIED" : "UNVERIFIED",
      status === "VALIDATED" || status === "REJECTED" ? user.id : null,
      status === "VALIDATED" || status === "REJECTED" ? ts : null,
      ts,
    ),
  );
  if (status === "VALIDATED") {
    const confidence = match.score >= 80 ? "HIGH" : "MEDIUM";
    const reason = `Domaine ${host} validé par un administrateur ; correspondance ${match.score}/100 (${match.independentSignals} signaux).`;
    if (input.kind === "WEBSITE") {
      stmts.push(
        db.prepare(
          "UPDATE companies SET web_status = 'OFFICIAL_SITE_FOUND', web_status_validated = 1, web_confidence = ?, web_confidence_reason = ?, web_checked_at = ?, match_score = ?, updated_at = ?, version = version + 1 WHERE id = ?",
          confidence,
          reason,
          ts,
          match.score,
          ts,
          id,
        ),
      );
    } else if (!["OFFICIAL_SITE_FOUND", "SITE_UNREACHABLE"].includes(company.web_status as string)) {
      stmts.push(
        db.prepare(
          "UPDATE companies SET web_status = 'SOCIAL_ONLY', web_status_validated = 1, web_confidence = ?, web_confidence_reason = ?, web_checked_at = ?, updated_at = ?, version = version + 1 WHERE id = ?",
          confidence,
          `Présence sociale officielle validée (${host}) ; aucun site officiel identifié.`,
          ts,
          ts,
          id,
        ),
      );
    }
  } else if (status === "REJECTED" && existing?.status === "VALIDATED" && input.kind === "WEBSITE") {
    stmts.push(db.prepare("UPDATE companies SET web_status = 'AMBIGUOUS', web_status_validated = 0, web_confidence = 'LOW', web_confidence_reason = 'Domaine officiel rejeté ; revue requise.', updated_at = ?, version = version + 1 WHERE id = ?", ts, id));
  } else if (status === "TO_REVIEW" && ["UNCHECKED", "SEARCHING", "ERROR"].includes(company.web_status as string)) {
    stmts.push(db.prepare("UPDATE companies SET web_status = 'AMBIGUOUS', web_confidence = 'LOW', web_confidence_reason = 'Candidat à revoir.', updated_at = ? WHERE id = ?", ts, id));
  }
  stmts.push(auditStmt(db, user.id, `domain.${input.action.toLowerCase()}`, "company", id, { hostname: host, status }, c.get("requestId")));
  await db.batch(stmts);
  const settings = await loadSettings(db, c.env);
  await recalculate(db, settings, id, user.id);
  return c.json({ data: { domainId, status, match } }, 201);
});

companiesRoutes.get("/companies/:id/audits", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  await getCompany(db, id);
  const rows = await db.all<Record<string, unknown>>("SELECT * FROM audits WHERE company_id = ? ORDER BY started_at DESC LIMIT 50", id);
  return c.json({ data: rows.map((r) => ({ ...r, result: json(r.result_json, null), result_json: undefined })) });
});

companiesRoutes.post("/companies/:id/recalculate", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  await getCompany(db, id);
  const settings = await loadSettings(db, c.env);
  const score = await recalculate(db, settings, id, c.get("user").id);
  return c.json({ data: score });
});

// ---------------------------------------------------------------- Contacts autorisés
companiesRoutes.get("/companies/:id/contacts", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  await getCompany(db, id);
  return c.json({ data: await db.all("SELECT * FROM contacts WHERE company_id = ? ORDER BY created_at", id) });
});

companiesRoutes.post("/companies/:id/contacts", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.ContactCreate);
  await getCompany(db, id);
  let value: string | null;
  if (input.type === "PHONE") value = normalizePhone(input.value);
  else if (input.type === "EMAIL") {
    value = normalizeEmail(input.value);
    // Courriel générique publié par l'entreprise seulement ; jamais deviné ni nominatif.
    if (value && !GENERIC_EMAIL_LOCALS.test(value.split("@")[0]!)) {
      throw badRequest("EMAIL_NOT_GENERIC", "Seuls les courriels génériques d'entreprise (info@, contact@, soumission@…) sont acceptés.");
    }
  } else {
    const u = normalizeSiteUrl(input.value);
    value = u.ok ? u.url.toString() : null;
  }
  if (!value) throw badRequest("CONTACT_INVALID", "Coordonnée invalide.");
  let evidenceUrl: string | null = null;
  if (input.evidenceUrl) {
    const e = normalizeSiteUrl(input.evidenceUrl);
    if (!e.ok) throw badRequest(e.code, e.reason);
    evidenceUrl = e.url.toString();
  }
  const ts = nowIso();
  const contactId = newId("con");
  const obsId = newId("obs");
  await db.batch([
    db.prepare(
      `INSERT INTO observations (id, company_id, source_id, type, value_json, evidence_url, method, observed_at, confidence, verification_status, verified_by, verified_at, created_at)
       VALUES (?, ?, 'src_manual', 'CONTACT_PUBLISHED', ?, ?, 'manual', ?, 'HIGH', ?, ?, ?, ?)`,
      obsId,
      id,
      JSON.stringify({ type: input.type, label: input.label ?? null }),
      evidenceUrl,
      ts,
      input.businessVerified ? "VERIFIED" : "UNVERIFIED",
      input.businessVerified ? user.id : null,
      input.businessVerified ? ts : null,
      ts,
    ),
    db.prepare(
      `INSERT INTO contacts (id, company_id, type, value_normalized, label, business_verified, source_observation_id, evidence_url, verified_at, verified_by, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      contactId,
      id,
      input.type,
      value,
      input.label ?? null,
      input.businessVerified,
      obsId,
      evidenceUrl,
      input.businessVerified ? ts : null,
      input.businessVerified ? user.id : null,
      ts,
      ts,
    ),
    auditStmt(db, user.id, "contact.create", "company", id, { type: input.type }, c.get("requestId")),
  ]);
  if (input.type !== "FORM" && (await isContactValueSuppressed(db, c.env, input.type, value))) {
    await applySuppression(db, c.env, { companyId: id, channel: input.type, reason: "Coordonnée présente sur la liste d'exclusion", actorId: user.id });
  }
  const settings = await loadSettings(db, c.env);
  await recalculate(db, settings, id, user.id);
  return c.json({ data: { id: contactId } }, 201);
});

// ---------------------------------------------------------------- Consentements (revue humaine)
companiesRoutes.post("/companies/:id/permissions", requireAdmin, async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.PermissionCreate);
  await getCompany(db, id);
  if (input.contactId) {
    const ct = await db.first<{ type: string }>("SELECT type FROM contacts WHERE id = ? AND company_id = ?", input.contactId, id);
    if (!ct) throw notFound("Contact");
    if (ct.type !== input.channel) throw badRequest("CHANNEL_MISMATCH", "Le canal ne correspond pas au contact.");
  }
  if (input.status === "VERIFIED" && input.channel === "EMAIL" && !input.expiresAt && input.basis !== "EXPRESS_CONSENT") {
    throw badRequest("EXPIRY_REQUIRED", "Un consentement tacite doit avoir une date d'échéance documentée.");
  }
  const ts = nowIso();
  const permId = newId("prm");
  await db.batch([
    db.prepare(
      `INSERT INTO contact_permissions (id, company_id, contact_id, channel, basis, evidence_ref, status, obtained_at, reviewed_at, expires_at, reviewed_by, conditions_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      permId,
      id,
      input.contactId ?? null,
      input.channel,
      input.basis,
      input.evidenceRef,
      input.status,
      input.obtainedAt ?? null,
      ts,
      input.expiresAt ?? null,
      user.id,
      JSON.stringify(input.conditions ?? {}),
      ts,
      ts,
    ),
    auditStmt(db, user.id, "permission.create", "company", id, { channel: input.channel, status: input.status, basis: input.basis }, c.get("requestId")),
  ]);
  if (input.status === "REVOKED") {
    await applySuppression(db, c.env, { companyId: id, channel: input.channel, reason: "Retrait du consentement", actorId: user.id, requestId: c.get("requestId") });
  }
  return c.json({ data: { id: permId } }, 201);
});

// ---------------------------------------------------------------- Exclusions
companiesRoutes.post("/companies/:id/suppressions", async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  const input = await body(c, schemas.SuppressionCreate);
  await getCompany(db, id);
  let value: { type: "PHONE" | "EMAIL"; normalized: string } | null = null;
  if (input.value) {
    const phone = normalizePhone(input.value);
    const email = normalizeEmail(input.value);
    if (phone) value = { type: "PHONE", normalized: phone };
    else if (email) value = { type: "EMAIL", normalized: email };
    else throw badRequest("CONTACT_INVALID", "Valeur d'exclusion invalide.");
  }
  const r = await applySuppression(db, c.env, { companyId: id, channel: input.channel, reason: input.reason, actorId: user.id, value, requestId: c.get("requestId") });
  return c.json({ data: r }, 201);
});

// ---------------------------------------------------------------- Brouillon / script
companiesRoutes.post("/companies/:id/draft", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const input = await body(c, schemas.DraftRequest);
  const company = await getCompany(db, id);
  const settings = await loadSettings(db, c.env);
  const el = await channelEligibility(db, settings, id);
  const findings = await db.all<{ id: string; value_json: string }>(
    `SELECT o.id, o.value_json FROM observations o JOIN audits a ON a.id = o.audit_id JOIN domains d ON d.id = a.domain_id
     WHERE o.company_id = ? AND o.result = 'FAIL' AND o.confidence IN ('HIGH','MEDIUM') AND d.status = 'VALIDATED' AND o.superseded_at IS NULL
     ORDER BY o.observed_at DESC LIMIT 5`,
    id,
  );
  const facts = {
    companyName: String(company.trade_name || company.legal_name),
    municipality: company.municipality as string | null,
    webStatus: company.web_status as "UNCHECKED",
    webStatusValidated: company.web_status_validated === 1,
    verifiedFindings: findings.map((f) => ({ observationId: f.id, label: json<{ label?: string }>(f.value_json, {}).label ?? "constat d'audit" })),
    senderName: settings.sender.businessName,
  };
  if (input.channel === "EMAIL") {
    if (!el.email.allowed) throw forbidden("CHANNEL_NOT_ALLOWED", "Prospection par courriel interdite pour ce prospect.", { reasons: el.email.reasons });
    const s = settings.sender;
    const draft = buildEmailDraft({
      ...facts,
      senderBusinessName: s.businessName!,
      senderPostalAddress: s.postalAddress!,
      senderContact: [s.contactEmail, s.contactPhone].filter(Boolean).join(" · "),
      unsubscribeText: s.unsubscribeText!,
    });
    return c.json({ data: { channel: "EMAIL", sendable: false, note: "Brouillon à copier ; l'application n'envoie aucun courriel.", ...draft } });
  }
  if (!el.phone.allowed) throw forbidden("CHANNEL_NOT_ALLOWED", "Appel de prospection non admissible pour ce prospect.", { reasons: el.phone.reasons });
  return c.json({ data: { channel: "PHONE", sendable: false, script: buildCallScript(facts), callWindow: { start: settings.compliance.callWindowStart, end: settings.compliance.callWindowEnd } } });
});

// ---------------------------------------------------------------- Suppression / purge admin
companiesRoutes.delete("/companies/:id", requireAdmin, async (c) => {
  const db = c.get("db");
  const user = c.get("user");
  const id = c.req.param("id");
  await getCompany(db, id);
  const reason = c.req.query("reason") ?? "";
  if (reason.trim().length < 3) throw badRequest("REASON_REQUIRED", "Motif requis (paramètre reason).");
  // Les exclusions (hachées) survivent à la purge : company_id passe à NULL (ON DELETE SET NULL).
  await db.batch([db.prepare("DELETE FROM companies WHERE id = ?", id), auditStmt(db, user.id, "company.purge", "company", id, { reason: reason.slice(0, 200) }, c.get("requestId"))]);
  return c.json({ data: { id, deleted: true } });
});

