/**
 * Réservation atomique du budget API (§9). Une seule instruction SQL conditionnelle :
 * D1 sérialise les écritures, donc deux réservations concurrentes ne peuvent pas
 * dépasser ensemble les plafonds mensuel, par job, journalier et la simultanéité.
 * Coûts en micro-CAD. Un résultat incertain reste compté (approche conservatrice).
 */
import { cadToMicros, nowIso, torontoDay, torontoMonth } from "@rwp/shared";
import type { Db } from "../db/index.js";
import { newId } from "../lib/ids.js";
import type { Settings } from "../services/settings.js";

const COUNTED = "('RESERVED','COMMITTED','UNCERTAIN')";

export interface Reservation {
  ok: boolean;
  usageId: string;
  reason?: "MONTHLY_CAP" | "JOB_CAP" | "DAILY_UNITS" | "CONCURRENCY" | "DUPLICATE";
}

export async function reserveBudget(
  db: Db,
  settings: Settings,
  args: { provider: string; jobId: string | null; jobItemId: string | null; requestKey: string; units: number; costMicros: number; jobBudgetMicros?: number },
): Promise<Reservation> {
  const now = nowIso();
  const day = torontoDay(now);
  const month = torontoMonth(now);
  const monthlyCap = cadToMicros(settings.budget.monthlyCad);
  const jobCap = args.jobBudgetMicros ?? cadToMicros(settings.budget.jobCad);
  const dailyUnits = settings.budget.searchesPerDay;
  const conc = settings.budget.concurrencyPerProvider;
  const id = newId("use");
  const r = await db.run(
    `INSERT INTO api_usage (id, provider, job_id, job_item_id, request_key, units, reserved_cost_micros, currency, state, day, month, occurred_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, 'CAD', 'RESERVED', ?, ?, ?
     WHERE (SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)), 0) FROM api_usage WHERE month = ? AND state IN ${COUNTED}) + ? <= ?
       AND (? IS NULL OR (SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)), 0) FROM api_usage WHERE job_id = ? AND state IN ${COUNTED}) + ? <= ?)
       AND (SELECT COALESCE(SUM(units), 0) FROM api_usage WHERE day = ? AND provider = ? AND state IN ${COUNTED}) + ? <= ?
       AND (SELECT COUNT(*) FROM api_usage WHERE provider = ? AND state = 'RESERVED') < ?
     ON CONFLICT(request_key) DO NOTHING`,
    id,
    args.provider,
    args.jobId,
    args.jobItemId,
    args.requestKey,
    args.units,
    args.costMicros,
    day,
    month,
    now,
    month,
    args.costMicros,
    monthlyCap,
    args.jobId,
    args.jobId,
    args.costMicros,
    jobCap,
    day,
    args.provider,
    args.units,
    dailyUnits,
    args.provider,
    conc,
  );
  if (r.meta.changes === 1) return { ok: true, usageId: id };
  if (await db.first("SELECT 1 FROM api_usage WHERE request_key = ?", args.requestKey)) return { ok: false, usageId: "", reason: "DUPLICATE" };
  // Diagnostic du plafond atteint (lecture seule, pour l'alerte).
  const m = await db.first<{ s: number }>(`SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)),0) AS s FROM api_usage WHERE month = ? AND state IN ${COUNTED}`, month);
  if ((m?.s ?? 0) + args.costMicros > monthlyCap) return { ok: false, usageId: "", reason: "MONTHLY_CAP" };
  if (args.jobId) {
    const j = await db.first<{ s: number }>(`SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)),0) AS s FROM api_usage WHERE job_id = ? AND state IN ${COUNTED}`, args.jobId);
    if ((j?.s ?? 0) + args.costMicros > jobCap) return { ok: false, usageId: "", reason: "JOB_CAP" };
  }
  const d = await db.first<{ s: number }>(`SELECT COALESCE(SUM(units),0) AS s FROM api_usage WHERE day = ? AND provider = ? AND state IN ${COUNTED}`, day, args.provider);
  if ((d?.s ?? 0) + args.units > dailyUnits) return { ok: false, usageId: "", reason: "DAILY_UNITS" };
  return { ok: false, usageId: "", reason: "CONCURRENCY" };
}

export async function settleUsage(db: Db, usageId: string, outcome: "COMMITTED" | "RELEASED" | "UNCERTAIN", actualMicros?: number) {
  await db.run(
    "UPDATE api_usage SET state = ?, actual_cost_micros = CASE WHEN ? = 'RELEASED' THEN 0 ELSE COALESCE(?, reserved_cost_micros) END WHERE id = ? AND state = 'RESERVED'",
    outcome,
    outcome,
    actualMicros ?? null,
    usageId,
  );
}

/** Réservations restées « en vol » (plantage) : marquées incertaines, jamais relancées aveuglément. */
export async function reconcileStaleReservations(db: Db, olderThanMs = 120_000): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  const r = await db.run("UPDATE api_usage SET state = 'UNCERTAIN' WHERE state = 'RESERVED' AND occurred_at < ?", cutoff);
  return r.meta.changes ?? 0;
}
