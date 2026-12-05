/** Jobs de recherche/audit : estimation, confirmation, traitement, annulation, reprise. */
import { Hono } from "hono";
import { schemas } from "@rwp/shared";
import { decodeCursor, encodeCursor, json } from "../db/index.js";
import { badRequest, notFound } from "../lib/errors.js";
import { body, query } from "../lib/validate.js";
import { requireAdmin } from "../security/auth.js";
import type { AppBindings } from "../types.js";
import { auditStmt } from "../services/audit-log.js";
import { loadSettings } from "../services/settings.js";
import { cancelJob, createJob, estimateJob, processJob, resumeJob, retryJob } from "../jobs/engine.js";

export const jobsRoutes = new Hono<AppBindings>();

jobsRoutes.get("/jobs", async (c) => {
  const q = query(c, schemas.PaginationQuery);
  const db = c.get("db");
  const cur = decodeCursor(q.cursor);
  const rows = await db.all<Record<string, unknown>>(
    `SELECT * FROM jobs ${cur ? "WHERE (created_at < ? OR (created_at = ? AND id < ?))" : ""} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ...(cur ? [cur[0], cur[0], cur[1]] : []),
    q.limit + 1,
  );
  const page = rows.slice(0, q.limit).map((r) => ({ ...r, counters: json(r.counters_json, {}), estimate: json(r.estimate_json, {}) }) as Record<string, unknown>);
  const last = page[page.length - 1];
  const settings = await loadSettings(db, c.env);
  const usage = await db.first<{ s: number }>(
    "SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)),0) AS s FROM api_usage WHERE month = ? AND state IN ('RESERVED','COMMITTED','UNCERTAIN')",
    new Date().toISOString().slice(0, 7),
  );
  return c.json({
    data: page,
    meta: {
      nextCursor: rows.length > q.limit && last ? encodeCursor([last.created_at, last.id]) : null,
      budget: { ...settings.budget, monthSpentMicros: usage?.s ?? 0 },
      queueBound: !!c.env.ENRICH_QUEUE,
    },
  });
});

jobsRoutes.get("/jobs/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const job = await db.first<Record<string, unknown>>("SELECT * FROM jobs WHERE id = ?", id);
  if (!job) throw notFound("Job");
  const items = await db.all<Record<string, unknown>>(
    `SELECT ji.id, ji.company_id, ji.state, ji.attempts, ji.next_attempt_at, ji.error_code, ji.error_detail, ji.result_json, ji.updated_at, c.legal_name, c.trade_name
     FROM job_items ji JOIN companies c ON c.id = ji.company_id WHERE ji.job_id = ? ORDER BY ji.id LIMIT 200`,
    id,
  );
  const usage = await db.all("SELECT provider, state, COUNT(*) AS n, SUM(units) AS units, SUM(COALESCE(actual_cost_micros, reserved_cost_micros)) AS micros FROM api_usage WHERE job_id = ? GROUP BY provider, state", id);
  return c.json({ data: { ...job, counters: json(job.counters_json, {}), estimate: json(job.estimate_json, {}), items: items.map((i) => ({ ...i, result: json(i.result_json, null) })), usage } });
});

jobsRoutes.post("/jobs", requireAdmin, async (c) => {
  const db = c.get("db");
  const input = await body(c, schemas.JobCreate);
  const settings = await loadSettings(db, c.env);
  if (input.dryRun || !input.confirm) {
    const estimate = await estimateJob(db, c.env, settings, input.kind, input.companyIds, input.provider);
    return c.json({ data: { dryRun: true, estimate } });
  }
  const r = await createJob(db, c.env, settings, { kind: input.kind, companyIds: input.companyIds, provider: input.provider, idempotencyKey: input.idempotencyKey, userId: c.get("user").id });
  await db.batch([auditStmt(db, c.get("user").id, "job.create", "job", r.id, { kind: input.kind, items: input.companyIds.length }, c.get("requestId"))]);
  return c.json({ data: r }, r.idempotent ? 200 : 201);
});

/** Repli local sans Queue : traitement borné déclenché manuellement. */
jobsRoutes.post("/jobs/:id/process", requireAdmin, async (c) => {
  const db = c.get("db");
  const limitRaw = Number(c.req.query("limit") ?? "5");
  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 10) throw badRequest("LIMIT_INVALID", "limit entre 1 et 10.");
  const r = await processJob(db, c.env, c.get("deps"), c.req.param("id"), limitRaw);
  return c.json({ data: r });
});

jobsRoutes.post("/jobs/:id/cancel", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  if (!(await db.first("SELECT 1 FROM jobs WHERE id = ?", id))) throw notFound("Job");
  const r = await cancelJob(db, id);
  await db.batch([auditStmt(db, c.get("user").id, "job.cancel", "job", id, r, c.get("requestId"))]);
  return c.json({ data: r });
});

jobsRoutes.post("/jobs/:id/retry", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  if (!(await db.first("SELECT 1 FROM jobs WHERE id = ?", id))) throw notFound("Job");
  return c.json({ data: await retryJob(db, c.env, id) });
});

jobsRoutes.post("/jobs/:id/resume", requireAdmin, async (c) => {
  const db = c.get("db");
  return c.json({ data: await resumeJob(db, c.env, c.req.param("id")) });
});
