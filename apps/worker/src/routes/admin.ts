/** Paramètres non secrets, revues, export autorisé, sources, journal et rétention. */
import { Hono } from "hono";
import { addDays, nowIso, schemas, toCsv, TRADES } from "@rwp/shared";
import { z } from "zod";
import { json } from "../db/index.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { body, parse, query } from "../lib/validate.js";
import { requireAdmin } from "../security/auth.js";
import type { AppBindings } from "../types.js";
import { auditStmt } from "../services/audit-log.js";
import { loadSettings, SETTING_SCHEMAS, type SettingKey } from "../services/settings.js";
import { SEARCH_PROVIDERS } from "../providers/search.js";

export const adminRoutes = new Hono<AppBindings>();

adminRoutes.get("/settings", async (c) => {
  const db = c.get("db");
  const s = await loadSettings(db, c.env);
  const env = c.env;
  // Jamais de valeur de secret : seulement configuré / non configuré.
  const secrets = {
    BRAVE_SEARCH_API_KEY: !!env.BRAVE_SEARCH_API_KEY,
    ANTHROPIC_API_KEY: !!env.ANTHROPIC_API_KEY,
    OPENAI_API_KEY: !!env.OPENAI_API_KEY,
    SUPPRESSION_HMAC_SECRET: !!env.SUPPRESSION_HMAC_SECRET,
    CLOUDFLARE_ACCESS: !!(env.CLOUDFLARE_ACCESS_TEAM_DOMAIN && env.CLOUDFLARE_ACCESS_AUD),
    ADMIN_ALLOWLIST: !!env.ADMIN_ALLOWLIST,
  };
  const providers = Object.values(SEARCH_PROVIDERS).map((p) => ({ name: p.name, ...p.availability(env, s), costPerRequestMicros: p.costPerRequestMicros(s) }));
  const sources = await db.all("SELECT id, name, kind, terms_url, permitted_use, exportable_fields_json, retention_days, approval_status, updated_at FROM sources ORDER BY name");
  return c.json({
    data: {
      settings: s,
      trades: TRADES,
      secrets,
      providers,
      sources,
      runtime: { appEnv: env.APP_ENV ?? "production", searchProvider: env.SEARCH_PROVIDER ?? "manual", aiProvider: env.AI_PROVIDER ?? "disabled", autoEnrichment: env.AUTO_ENRICHMENT_ENABLED === "true", queueBound: !!env.ENRICH_QUEUE },
    },
  });
});

adminRoutes.patch("/settings", requireAdmin, async (c) => {
  const db = c.get("db");
  const input = await body(c, schemas.SettingsPatch);
  if (!(input.key in SETTING_SCHEMAS)) throw badRequest("SETTING_UNKNOWN", "Paramètre inconnu.");
  const key = input.key as SettingKey;
  const value = parse(SETTING_SCHEMAS[key], input.value);
  if (key === "scoringWeights") {
    const cur = await loadSettings(db, c.env);
    if ((value as { version: number }).version <= cur.scoringWeights.version) throw badRequest("WEIGHTS_VERSION", "Toute modification des pondérations exige une nouvelle version (recalcul explicite ensuite).");
  }
  const ts = nowIso();
  const existing = await db.first<{ version: number }>("SELECT version FROM settings WHERE key = ?", key);
  if (existing && input.version !== undefined && existing.version !== input.version) throw conflict("VERSION_CONFLICT", "Paramètre modifié ailleurs.");
  await db.batch([
    db.prepare(
      "INSERT INTO settings (key, value_json, version, updated_at, updated_by) VALUES (?, ?, 1, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, version = settings.version + 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
      key,
      JSON.stringify(value),
      ts,
      c.get("user").id,
    ),
    auditStmt(db, c.get("user").id, "settings.update", "settings", key, {}, c.get("requestId")),
  ]);
  return c.json({ data: { key, value } });
});

/** Approbation documentée d'une source (droits de réutilisation vérifiés par l'administrateur). */
adminRoutes.patch("/sources/:id", requireAdmin, async (c) => {
  const db = c.get("db");
  const input = await body(c, z.object({ approvalStatus: z.enum(["PENDING", "APPROVED", "REJECTED"]), permittedUse: z.string().trim().min(10).max(2000), retentionDays: z.number().int().min(1).nullable().optional() }));
  const id = c.req.param("id");
  const r = await db.run("UPDATE sources SET approval_status = ?, permitted_use = ?, retention_days = COALESCE(?, retention_days), updated_at = ? WHERE id = ?", input.approvalStatus, input.permittedUse, input.retentionDays ?? null, nowIso(), id);
  if (!r.meta.changes) throw notFound("Source");
  await db.batch([auditStmt(db, c.get("user").id, "source.update", "source", id, { approvalStatus: input.approvalStatus }, c.get("requestId"))]);
  return c.json({ data: { id, approvalStatus: input.approvalStatus } });
});

// ---------------------------------------------------------------- Revues
adminRoutes.get("/reviews", async (c) => {
  const q = query(c, z.object({ status: z.enum(["OPEN", "RESOLVED", "DISMISSED"]).default("OPEN"), kind: z.string().max(30).optional() }));
  const rows = await c.get("db").all<Record<string, unknown>>(
    `SELECT r.*, c.legal_name, c.municipality, rc.legal_name AS related_legal_name, rc.municipality AS related_municipality
     FROM review_items r LEFT JOIN companies c ON c.id = r.company_id LEFT JOIN companies rc ON rc.id = r.related_company_id
     WHERE r.status = ? ${q.kind ? "AND r.kind = ?" : ""} ORDER BY r.created_at DESC LIMIT 200`,
    q.status,
    ...(q.kind ? [q.kind] : []),
  );
  return c.json({ data: rows.map((r) => ({ ...r, detail: json(r.detail_json, {}) })) });
});

adminRoutes.patch("/reviews/:id", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const input = await body(c, schemas.ReviewResolve);
  const r = await db.first<{ company_id: string | null }>("SELECT company_id FROM review_items WHERE id = ? AND status = 'OPEN'", id);
  if (!r) throw notFound("Revue ouverte");
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE review_items SET status = ?, resolution_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?", input.status, input.note, c.get("user").id, ts, id),
    db.prepare(
      "UPDATE companies SET review_required = CASE WHEN EXISTS (SELECT 1 FROM review_items WHERE company_id = companies.id AND status = 'OPEN' AND id != ?) THEN 1 ELSE 0 END, updated_at = ? WHERE id = ?",
      id,
      ts,
      r.company_id,
    ),
    auditStmt(db, c.get("user").id, "review.resolve", "review", id, { status: input.status }, c.get("requestId")),
  ]);
  return c.json({ data: { id, status: input.status } });
});

// ---------------------------------------------------------------- Export autorisé
const INTERNAL_FIELDS = ["id", "web_status", "web_status_validated", "web_checked_at", "score_current", "priority", "score_provisional"] as const;
const SOURCE_FIELDS: Record<string, string> = { legal_name: "legal_name", trade_name: "trade_name", municipality: "municipality", region: "region", source_date: "source_date" };

adminRoutes.get("/exports/companies", requireAdmin, async (c) => {
  const q = query(c, z.object({ scope: z.enum(["real", "demo"]).default("real"), webStatus: z.string().max(30).optional(), priority: z.enum(["A", "B", "C", "D"]).optional() }));
  const db = c.get("db");
  const sources = await db.all<{ id: string; name: string; approval_status: string; exportable_fields_json: string }>("SELECT id, name, approval_status, exportable_fields_json FROM sources");
  const allowed = new Map(sources.map((s) => [s.id, { name: s.name, approved: s.approval_status === "APPROVED", fields: new Set(json<string[]>(s.exportable_fields_json, [])) }]));
  const where = ["c.deleted_at IS NULL", "c.is_demo = ?"];
  const params: unknown[] = [q.scope === "demo" ? 1 : 0];
  if (q.webStatus) {
    where.push("c.web_status = ?");
    params.push(q.webStatus);
  }
  if (q.priority) {
    where.push("c.priority = ?");
    params.push(q.priority);
  }
  const rows = await db.all<Record<string, unknown>>(
    `SELECT c.*, CASE c.origin WHEN 'MANUAL' THEN 'src_manual' WHEN 'DEMO' THEN 'src_demo' ELSE CASE WHEN c.is_demo = 1 THEN 'src_demo' ELSE 'src_rbq' END END AS src
     FROM companies c WHERE ${where.join(" AND ")} ORDER BY c.score_current DESC, c.id LIMIT 5000`,
    ...params,
  );
  const headers = [...INTERNAL_FIELDS, ...Object.keys(SOURCE_FIELDS), "source", "source_approved", "exported_at"];
  const exportedAt = nowIso();
  const data = rows.map((r) => {
    const src = allowed.get(String(r.src));
    const out: unknown[] = INTERNAL_FIELDS.map((f) => r[f]);
    // Champ de source exporté seulement si la source est approuvée ET le champ autorisé.
    for (const f of Object.keys(SOURCE_FIELDS)) out.push(src?.approved && src.fields.has(f) ? r[SOURCE_FIELDS[f]!] : "[restreint]");
    out.push(src?.name ?? "inconnue", src?.approved ? "oui" : "non", exportedAt);
    return out;
  });
  await db.batch([auditStmt(db, c.get("user").id, "export.companies", "export", null, { rows: data.length, scope: q.scope }, c.get("requestId"))]);
  // Aucune coordonnée exportée : pas de liste de diffusion.
  return new Response(toCsv(headers, data), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="prospects-${q.scope}-${exportedAt.slice(0, 10)}.csv"` },
  });
});

// ---------------------------------------------------------------- Journal et rétention
adminRoutes.get("/audit-log", requireAdmin, async (c) => {
  const rows = await c.get("db").all("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 200");
  return c.json({ data: rows });
});

adminRoutes.get("/retention", requireAdmin, async (c) => {
  const db = c.get("db");
  const s = await loadSettings(db, c.env);
  const now = nowIso();
  const inactiveCutoff = addDays(now, -30 * s.retention.inactiveProspectMonths);
  const [inactive, staleAudits, oldLogs] = await Promise.all([
    db.all(
      `SELECT c.id, c.legal_name, c.updated_at FROM companies c WHERE c.deleted_at IS NULL AND c.updated_at < ?
         AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.company_id = c.id AND a.occurred_at >= ?)
         AND NOT EXISTS (SELECT 1 FROM opportunities o WHERE o.company_id = c.id AND o.stage = 'WON') ORDER BY c.updated_at LIMIT 200`,
      inactiveCutoff,
      inactiveCutoff,
    ),
    db.first<{ n: number }>("SELECT COUNT(*) AS n FROM audits WHERE expires_at IS NOT NULL AND expires_at < ?", now),
    db.first<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE created_at < ?", addDays(now, -s.retention.logsDays)),
  ]);
  return c.json({ data: { policy: s.retention, inactiveProspects: inactive, staleAudits: staleAudits?.n ?? 0, logsToPurge: oldLogs?.n ?? 0, note: "Propositions de revue : aucune purge automatique. Les exclusions et preuves de conformité sont conservées selon la durée légale définie par le responsable." } });
});

adminRoutes.post("/retention/purge-logs", requireAdmin, async (c) => {
  const db = c.get("db");
  const s = await loadSettings(db, c.env);
  const r = await db.run("DELETE FROM audit_log WHERE created_at < ? AND action NOT LIKE 'suppression.%' AND action NOT LIKE 'permission.%'", addDays(nowIso(), -s.retention.logsDays));
  await db.batch([auditStmt(db, c.get("user").id, "retention.purge_logs", "audit_log", null, { deleted: r.meta.changes ?? 0 }, c.get("requestId"))]);
  return c.json({ data: { deleted: r.meta.changes ?? 0 } });
});
