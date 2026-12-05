/**
 * Moteur de jobs idempotents (§9). File « at-least-once » : réclamation atomique conditionnelle
 * avec bail expirant ; un message dupliqué ne duplique ni prospect, ni audit, ni coût.
 * Aucune promesse « exactly-once » : un résultat incertain bloque l'élément pour revue manuelle.
 */
import { addDays, AUDIT_LIMITS, computeMatch, companyNameKey, isNonOfficialHost, isSocialHost, nowIso, registrableHost, searchKey, checkExternalUrl, type JobKind } from "@rwp/shared";
import type { Db } from "../db/index.js";
import { json } from "../db/index.js";
import type { Env } from "../env.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { runHttpAudit } from "../providers/audit.js";
import { SEARCH_PROVIDERS, selectSearchProvider, type SearchProvider } from "../providers/search.js";
import { buildSearchQueries } from "../routes/companies.js";
import { recalculate } from "../services/scoring.js";
import { loadSettings, type Settings } from "../services/settings.js";
import type { Deps } from "../types.js";
import { reconcileStaleReservations, reserveBudget, settleUsage } from "./budget.js";

export const MAX_ATTEMPTS = 3;
const LEASE_MS = 90_000;
const RETRYABLE_CODES = new Set(["TIMEOUT", "RATE_LIMITED", "UPSTREAM_5XX", "NETWORK", "ERROR", "BUDGET_PAUSED", "DOMAIN_BUSY"]);

export interface Estimate {
  kind: JobKind;
  provider: string;
  items: number;
  skipped: { companyId: string; reason: string }[];
  maxUnits: number;
  costPerUnitMicros: number | null;
  highEstimateMicros: number | null;
  jobCapMicros: number;
  monthlyCapMicros: number;
  monthSpentMicros: number;
  withinJobCap: boolean;
  providerEnabled: boolean;
  providerReason: string;
}

function providerFor(env: Env, settings: Settings, kind: JobKind, requested?: string): { name: string; provider: SearchProvider | null; enabled: boolean; reason: string; cost: number | null } {
  if (kind === "AUDIT") {
    const enabled = settings.providers.httpAudit.enabled;
    return { name: "http-html-v1", provider: null, enabled, reason: enabled ? "Audit HTTP/HTML léger (gratuit, domaines validés seulement)." : "Audit HTTP désactivé dans les paramètres.", cost: 0 };
  }
  const p = requested ? SEARCH_PROVIDERS[requested as "mock" | "brave"] : selectSearchProvider(env, settings);
  if (!p) return { name: requested ?? "?", provider: null, enabled: false, reason: "Fournisseur inconnu.", cost: null };
  const a = p.availability(env, settings);
  return { name: p.name, provider: p, enabled: a.enabled, reason: a.reason, cost: p.costPerRequestMicros(settings) };
}

export async function estimateJob(db: Db, env: Env, settings: Settings, kind: JobKind, companyIds: string[], requested?: string): Promise<Estimate> {
  const prov = providerFor(env, settings, kind, requested);
  const ids = [...new Set(companyIds)];
  const rows = await db.all<{ id: string; searches_done: number; is_demo: number; has_domain: number; excluded: number }>(
    `SELECT c.id, c.searches_done, c.is_demo,
       EXISTS (SELECT 1 FROM domains d WHERE d.company_id = c.id AND d.kind = 'WEBSITE' AND d.status = 'VALIDATED') AS has_domain,
       EXISTS (SELECT 1 FROM suppressions s WHERE s.company_id = c.id AND s.active = 1 AND s.channel = 'ALL') AS excluded
     FROM companies c WHERE c.deleted_at IS NULL AND c.id IN (${ids.map(() => "?").join(",")})`,
    ...ids,
  );
  const found = new Map(rows.map((r) => [r.id, r]));
  const skipped: Estimate["skipped"] = [];
  let items = 0;
  let units = 0;
  for (const id of ids) {
    const r = found.get(id);
    if (!r) skipped.push({ companyId: id, reason: "Introuvable" });
    else if (kind === "AUDIT" && !r.has_domain) skipped.push({ companyId: id, reason: "Aucun domaine officiel validé" });
    else if (kind === "SEARCH" && r.searches_done >= settings.budget.searchesPerCompany) skipped.push({ companyId: id, reason: "Nombre maximal de recherches atteint" });
    else if (kind === "SEARCH" && prov.name === "mock" && !r.is_demo) skipped.push({ companyId: id, reason: "Simulation réservée aux fiches de démo" });
    else {
      items += 1;
      units += kind === "AUDIT" ? AUDIT_LIMITS.maxPages + 1 : settings.budget.searchesPerCompany - r.searches_done;
    }
  }
  const month = await db.first<{ s: number }>(
    "SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)),0) AS s FROM api_usage WHERE month = ? AND state IN ('RESERVED','COMMITTED','UNCERTAIN')",
    nowIso().slice(0, 7),
  );
  const jobCap = Math.round(settings.budget.jobCad * 1_000_000);
  const high = prov.cost == null ? null : units * prov.cost;
  return {
    kind,
    provider: prov.name,
    items,
    skipped,
    maxUnits: units,
    costPerUnitMicros: prov.cost,
    highEstimateMicros: high,
    jobCapMicros: jobCap,
    monthlyCapMicros: Math.round(settings.budget.monthlyCad * 1_000_000),
    monthSpentMicros: month?.s ?? 0,
    withinJobCap: high != null && high <= jobCap,
    providerEnabled: prov.enabled,
    providerReason: prov.reason,
  };
}

export async function createJob(db: Db, env: Env, settings: Settings, args: { kind: JobKind; companyIds: string[]; provider?: string; idempotencyKey: string; userId: string }) {
  const existing = await db.first<{ id: string }>("SELECT id FROM jobs WHERE idempotency_key = ?", args.idempotencyKey);
  if (existing) return { id: existing.id, idempotent: true };
  const est = await estimateJob(db, env, settings, args.kind, args.companyIds, args.provider);
  if (!est.providerEnabled) throw badRequest("PROVIDER_DISABLED", est.providerReason);
  if (est.costPerUnitMicros == null) throw badRequest("PRICE_UNKNOWN", "Prix du fournisseur inconnu : aucun appel payant.");
  if (est.items === 0) throw badRequest("NO_ELIGIBLE_ITEMS", "Aucun élément admissible.", { skipped: est.skipped });
  const id = newId("job");
  const ts = nowIso();
  const skippedIds = new Set(est.skipped.map((s) => s.companyId));
  const stmts = [
    db.prepare(
      `INSERT INTO jobs (id, kind, state, provider, parameters_json, counters_json, cancel_requested, created_by, budget_cents, estimate_json, idempotency_key, created_at, updated_at)
       VALUES (?, ?, 'QUEUED', ?, ?, '{}', 0, ?, ?, ?, ?, ?, ?)`,
      id,
      args.kind,
      est.provider,
      JSON.stringify({ companyCount: args.companyIds.length }),
      args.userId,
      Math.round(settings.budget.jobCad * 100),
      JSON.stringify(est),
      args.idempotencyKey,
      ts,
      ts,
    ),
  ];
  for (const cid of [...new Set(args.companyIds)].filter((x) => !skippedIds.has(x))) {
    stmts.push(
      db.prepare(
        "INSERT INTO job_items (id, job_id, company_id, idempotency_key, state, attempts, updated_at) VALUES (?, ?, ?, ?, 'PENDING', 0, ?) ON CONFLICT DO NOTHING",
        newId("jit"),
        id,
        cid,
        `${args.kind}:${id}:${cid}`,
        ts,
      ),
    );
  }
  await db.batch(stmts);
  if (env.ENRICH_QUEUE) await env.ENRICH_QUEUE.send({ jobId: id });
  return { id, idempotent: false, estimate: est };
}

interface ItemRow {
  id: string;
  job_id: string;
  company_id: string;
  idempotency_key: string;
  state: string;
  attempts: number;
}

/** Réclamation atomique : une seule instruction conditionnelle, RETURNING. */
export async function claimItem(db: Db, jobId: string): Promise<(ItemRow & { prev_state: string }) | null> {
  const now = nowIso();
  const lease = new Date(Date.now() + LEASE_MS).toISOString();
  const cond = "(state = 'PENDING' OR (state = 'RETRYABLE_ERROR' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)) OR (state = 'RUNNING' AND lease_until < ?))";
  const candidate = await db.first<{ id: string; state: string }>(`SELECT id, state FROM job_items WHERE job_id = ? AND ${cond} ORDER BY id LIMIT 1`, jobId, now, now);
  if (!candidate) return null;
  const row = await db.first<ItemRow>(
    `UPDATE job_items SET state = 'RUNNING', attempts = attempts + 1, lease_until = ?, updated_at = ? WHERE id = ? AND ${cond} RETURNING id, job_id, company_id, idempotency_key, state, attempts`,
    lease,
    now,
    candidate.id,
    now,
    now,
  );
  return row ? { ...row, prev_state: candidate.state } : null;
}

type ItemOutcome =
  | { kind: "SUCCESS"; result: unknown }
  | { kind: "SKIPPED"; code: string; detail: string }
  | { kind: "RETRY"; code: string; detail: string; retryAfterSeconds?: number; pauseJob?: string }
  | { kind: "FINAL"; code: string; detail: string };

function backoffSeconds(attempt: number, retryAfter?: number) {
  if (retryAfter) return retryAfter;
  return Math.round(30 * 2 ** (attempt - 1) + Math.random() * 15);
}

async function finishItem(db: Db, item: ItemRow, outcome: ItemOutcome) {
  const ts = nowIso();
  if (outcome.kind === "SUCCESS") {
    await db.run("UPDATE job_items SET state = 'SUCCESS', lease_until = NULL, error_code = NULL, error_detail = NULL, result_json = ?, updated_at = ? WHERE id = ?", JSON.stringify(outcome.result ?? {}), ts, item.id);
  } else if (outcome.kind === "SKIPPED") {
    await db.run("UPDATE job_items SET state = 'SKIPPED', lease_until = NULL, error_code = ?, error_detail = ?, updated_at = ? WHERE id = ?", outcome.code, outcome.detail, ts, item.id);
  } else if (outcome.kind === "RETRY" && item.attempts < MAX_ATTEMPTS) {
    const next = new Date(Date.now() + backoffSeconds(item.attempts, outcome.retryAfterSeconds) * 1000).toISOString();
    await db.run("UPDATE job_items SET state = 'RETRYABLE_ERROR', lease_until = NULL, next_attempt_at = ?, error_code = ?, error_detail = ?, updated_at = ? WHERE id = ?", next, outcome.code, outcome.detail, ts, item.id);
  } else {
    await db.run("UPDATE job_items SET state = 'FINAL_ERROR', lease_until = NULL, error_code = ?, error_detail = ?, updated_at = ? WHERE id = ?", outcome.code, outcome.detail, ts, item.id);
  }
  if (outcome.kind === "RETRY" && outcome.pauseJob) {
    await db.run("UPDATE jobs SET state = 'PAUSED', pause_reason = ?, updated_at = ? WHERE id = ? AND state IN ('QUEUED','RUNNING')", outcome.pauseJob, ts, item.job_id);
  }
}

export async function refreshJobState(db: Db, jobId: string) {
  const counts = await db.all<{ state: string; n: number }>("SELECT state, COUNT(*) AS n FROM job_items WHERE job_id = ? GROUP BY state", jobId);
  const c: Record<string, number> = Object.fromEntries(counts.map((r) => [r.state, r.n]));
  const job = await db.first<{ state: string; cancel_requested: number }>("SELECT state, cancel_requested FROM jobs WHERE id = ?", jobId);
  if (!job) return;
  const active = (c.PENDING ?? 0) + (c.RUNNING ?? 0) + (c.RETRYABLE_ERROR ?? 0);
  let state = job.state;
  if (job.cancel_requested && (c.RUNNING ?? 0) === 0) state = "CANCELLED";
  else if (active === 0 && job.state !== "CANCELLED") {
    const ok = (c.SUCCESS ?? 0) + (c.SKIPPED ?? 0);
    const err = c.FINAL_ERROR ?? 0;
    state = err === 0 ? "COMPLETED" : ok === 0 ? "FAILED" : "PARTIAL";
  }
  const ts = nowIso();
  await db.run(
    "UPDATE jobs SET state = ?, counters_json = ?, ended_at = CASE WHEN ? IN ('COMPLETED','FAILED','PARTIAL','CANCELLED') THEN COALESCE(ended_at, ?) ELSE NULL END, updated_at = ? WHERE id = ?",
    state,
    JSON.stringify(c),
    state,
    ts,
    ts,
    jobId,
  );
}

/** Traite jusqu'à `limit` éléments (consommateur de file ou repli manuel). */
export async function processJob(db: Db, env: Env, deps: Deps, jobId: string, limit = 5): Promise<{ processed: number; state: string }> {
  const job = await db.first<{ id: string; kind: JobKind; state: string; provider: string; cancel_requested: number; budget_cents: number }>("SELECT * FROM jobs WHERE id = ?", jobId);
  if (!job) throw notFound("Job");
  if (job.cancel_requested || ["CANCELLED", "COMPLETED", "FAILED", "PARTIAL"].includes(job.state)) {
    await refreshJobState(db, jobId);
    return { processed: 0, state: job.cancel_requested ? "CANCELLED" : job.state };
  }
  if (job.state === "PAUSED") throw conflict("JOB_PAUSED", "Job en pause : reprendre explicitement après vérification du quota.");
  await reconcileStaleReservations(db);
  const settings = await loadSettings(db, env);
  await db.run("UPDATE jobs SET state = 'RUNNING', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ? AND state = 'QUEUED'", nowIso(), nowIso(), jobId);
  let processed = 0;
  for (let i = 0; i < limit; i++) {
    const cur = await db.first<{ cancel_requested: number; state: string }>("SELECT cancel_requested, state FROM jobs WHERE id = ?", jobId);
    if (!cur || cur.cancel_requested || cur.state === "PAUSED") break;
    const item = await claimItem(db, jobId);
    if (!item) break;
    // Bail expiré avec réservation encore « en vol » : résultat incertain → revue manuelle.
    if (item.prev_state === "RUNNING") {
      const inflight = await db.first("SELECT 1 FROM api_usage WHERE job_item_id = ? AND state IN ('RESERVED','UNCERTAIN') LIMIT 1", item.id);
      if (inflight) {
        await db.run("UPDATE api_usage SET state = 'UNCERTAIN' WHERE job_item_id = ? AND state = 'RESERVED'", item.id);
        await finishItem(db, item, { kind: "FINAL", code: "UNCERTAIN_NEEDS_REVIEW", detail: "Appel externe au résultat incertain : réconciliation manuelle requise (pas de nouvel appel)." });
        processed += 1;
        continue;
      }
    }
    let outcome: ItemOutcome;
    try {
      outcome = job.kind === "SEARCH" ? await processSearchItem(db, env, deps, settings, job, item) : await processAuditItem(db, env, deps, settings, item);
    } catch (e) {
      outcome = { kind: "RETRY", code: "ERROR", detail: String((e as Error).message ?? e).slice(0, 200) };
    }
    await finishItem(db, item, outcome);
    processed += 1;
  }
  await refreshJobState(db, jobId);
  const after = await db.first<{ state: string }>("SELECT state FROM jobs WHERE id = ?", jobId);
  return { processed, state: after?.state ?? "UNKNOWN" };
}

// ------------------------------------------------------------------ Recherche
async function processSearchItem(db: Db, env: Env, deps: Deps, settings: Settings, job: { id: string; provider: string; budget_cents: number }, item: ItemRow): Promise<ItemOutcome> {
  const company = await db.first<{ id: string; legal_name: string; trade_name: string | null; municipality: string | null; search_name: string; is_demo: number; web_status: string; searches_done: number; primary_trade: string | null }>(
    "SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL",
    item.company_id,
  );
  if (!company) return { kind: "SKIPPED", code: "NOT_FOUND", detail: "Entreprise introuvable." };
  const provider = SEARCH_PROVIDERS[job.provider as "mock" | "brave"];
  if (!provider) return { kind: "FINAL", code: "PROVIDER_UNKNOWN", detail: job.provider };
  const avail = provider.availability(env, settings);
  if (!avail.enabled) return { kind: "FINAL", code: "PROVIDER_DISABLED", detail: avail.reason };
  const cost = provider.costPerRequestMicros(settings);
  if (cost == null) return { kind: "FINAL", code: "PRICE_UNKNOWN", detail: "Prix inconnu." };
  const remaining = settings.budget.searchesPerCompany - company.searches_done;
  if (remaining <= 0) return { kind: "SKIPPED", code: "MAX_SEARCHES", detail: "Nombre maximal de recherches atteint." };
  const queries = buildSearchQueries(company, settings.budget.searchesPerCompany).slice(company.searches_done, company.searches_done + remaining);
  const candidates = new Map<string, { url: string; title: string; social: boolean }>();
  let okQueries = 0;
  for (let qi = 0; qi < queries.length; qi++) {
    const q = queries[qi]!.query;
    const res = await reserveBudget(db, settings, {
      provider: provider.name,
      jobId: job.id,
      jobItemId: item.id,
      requestKey: `${item.idempotency_key}:q${company.searches_done + qi}:a${item.attempts}`,
      units: 1,
      costMicros: cost,
      jobBudgetMicros: job.budget_cents * 10_000,
    });
    if (!res.ok) {
      // Quota/plafond atteint : pause et alerte, aucune bascule vers un autre service payant.
      await recordSearch(db, company.id, okQueries, provider.sourceId, candidates.size);
      if (res.reason === "CONCURRENCY") return { kind: "RETRY", code: "BUDGET_PAUSED", detail: "Simultanéité maximale atteinte.", retryAfterSeconds: 5 };
      return { kind: "RETRY", code: "BUDGET_PAUSED", detail: `Plafond atteint (${res.reason}).`, pauseJob: `QUOTA_${res.reason}` };
    }
    const out = await provider.search(q, { env, deps, company });
    if (out.status === "OK") await settleUsage(db, res.usageId, "COMMITTED");
    else await settleUsage(db, res.usageId, out.notSent ? "RELEASED" : out.status === "TIMEOUT" ? "UNCERTAIN" : "COMMITTED");
    if (out.status !== "OK") {
      // Échec technique : jamais de conclusion « aucun site » (AC05).
      await recordSearch(db, company.id, okQueries, provider.sourceId, candidates.size);
      const detail = `Recherche interrompue (${out.status}) ; statut web inchangé.`;
      if (out.status === "RATE_LIMITED") return { kind: "RETRY", code: "RATE_LIMITED", detail, retryAfterSeconds: out.retryAfterSeconds, pauseJob: "PROVIDER_RATE_LIMITED" };
      if (out.status === "TIMEOUT") return { kind: "RETRY", code: "TIMEOUT", detail };
      if (out.status === "ERROR") return { kind: "RETRY", code: "UPSTREAM_5XX", detail };
      if (out.status === "FORBIDDEN" || out.status === "NO_KEY") return { kind: "FINAL", code: out.status, detail: `${detail} Vérifier la clé ; aucune relance automatique.` };
      return { kind: "FINAL", code: out.status, detail };
    }
    okQueries += 1;
    for (const r of out.results) {
      const u = checkExternalUrl(r.url);
      if (!u.ok) continue;
      const host = registrableHost(u.url.hostname);
      const social = isSocialHost(host);
      if (isNonOfficialHost(host) && !social) continue; // annuaires et plateformes tierces filtrés
      if (!candidates.has(host)) candidates.set(host, { url: `${u.url.protocol}//${u.url.hostname}/`, title: r.title, social });
    }
  }
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const nameKey = companyNameKey(company.trade_name || company.legal_name);
  for (const [host, cand] of candidates) {
    const titleKey = searchKey(cand.title);
    const match = computeMatch({
      nameMatch: nameKey.length > 2 && (titleKey.includes(nameKey) || host.replace(/[^a-z0-9]/g, "").includes(nameKey.replace(/\s/g, ""))) ? true : null,
      locationMatch: company.municipality && titleKey.includes(searchKey(company.municipality)) ? true : null,
    });
    stmts.push(
      db.prepare(
        `INSERT INTO domains (id, company_id, normalized_url, hostname, kind, match_score, match_breakdown_json, status, evidence_note, proposed_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'TO_REVIEW', ?, ?, ?, ?) ON CONFLICT(company_id, hostname) DO NOTHING`,
        newId("dom"),
        company.id,
        cand.url,
        host,
        cand.social ? "SOCIAL" : "WEBSITE",
        match.score,
        JSON.stringify(match),
        `Candidat proposé par ${provider.name} ; revue humaine requise.`,
        provider.name,
        ts,
        ts,
      ),
    );
  }
  const websites = [...candidates.values()].filter((c) => !c.social).length;
  if (!["OFFICIAL_SITE_FOUND", "SITE_UNREACHABLE", "SOCIAL_ONLY"].includes(company.web_status)) {
    if (candidates.size > 0) {
      stmts.push(db.prepare("UPDATE companies SET web_status = 'AMBIGUOUS', web_status_validated = 0, web_confidence = 'LOW', web_confidence_reason = ?, web_checked_at = ?, updated_at = ? WHERE id = ?", `${candidates.size} candidat(s) à revoir (${websites} site(s), ${candidates.size - websites} réseau(x)).`, ts, ts, company.id));
    } else if (okQueries === queries.length && okQueries > 0) {
      // Conclusion provisoire : aucune preuve d'absence ; validation humaine requise avant usage.
      stmts.push(db.prepare("UPDATE companies SET web_status = 'NO_SITE_FOUND', web_status_validated = 0, web_confidence = 'LOW', web_confidence_reason = ?, web_checked_at = ?, updated_at = ? WHERE id = ?", `Aucun site identifié après ${company.searches_done + okQueries} recherche(s) ; à valider par une personne.`, ts, ts, company.id));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await recordSearch(db, company.id, okQueries, provider.sourceId, candidates.size);
  await recalculate(db, settings, company.id, null);
  return { kind: "SUCCESS", result: { queries: okQueries, candidates: candidates.size } };
}

async function recordSearch(db: Db, companyId: string, okQueries: number, sourceId: string, candidates: number) {
  if (okQueries === 0) return;
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE companies SET searches_done = searches_done + ?, web_checked_at = ?, updated_at = ? WHERE id = ?", okQueries, ts, ts, companyId),
    db.prepare(
      "INSERT INTO observations (id, company_id, source_id, type, value_json, method, observed_at, confidence, verification_status, created_at) VALUES (?, ?, ?, 'SEARCH_PERFORMED', ?, 'search-job', ?, 'LOW', 'UNVERIFIED', ?)",
      newId("obs"),
      companyId,
      sourceId,
      // Aucun résultat brut ni extrait conservé : seulement des compteurs.
      JSON.stringify({ queries: okQueries, candidates }),
      ts,
      ts,
    ),
  ]);
}

// ------------------------------------------------------------------ Audit
async function processAuditItem(db: Db, env: Env, deps: Deps, settings: Settings, item: ItemRow): Promise<ItemOutcome> {
  if (!settings.providers.httpAudit.enabled) return { kind: "FINAL", code: "PROVIDER_DISABLED", detail: "Audit désactivé." };
  const domain = await db.first<{ id: string; normalized_url: string; hostname: string }>(
    "SELECT id, normalized_url, hostname FROM domains WHERE company_id = ? AND kind = 'WEBSITE' AND status = 'VALIDATED' ORDER BY verified_at DESC LIMIT 1",
    item.company_id,
  );
  if (!domain) return { kind: "SKIPPED", code: "NO_VALIDATED_DOMAIN", detail: "Aucun domaine officiel validé." };
  // Une seule requête concurrente par domaine.
  const busy = await db.first("SELECT 1 FROM audits WHERE domain_id = ? AND status = 'RUNNING' AND started_at > ? LIMIT 1", domain.id, new Date(Date.now() - 120_000).toISOString());
  if (busy) return { kind: "RETRY", code: "DOMAIN_BUSY", detail: "Audit déjà en cours pour ce domaine.", retryAfterSeconds: 60 };
  const auditId = newId("aud");
  const started = nowIso();
  await db.run(
    "INSERT INTO audits (id, company_id, domain_id, method, status, started_at, version, is_fixture) VALUES (?, ?, ?, 'http-html-v1', 'RUNNING', ?, 1, ?)",
    auditId,
    item.company_id,
    domain.id,
    started,
    deps.auditIsFixture ? 1 : 0,
  );
  const run = await runHttpAudit(domain.normalized_url, deps);
  const ended = nowIso();
  const expires = addDays(ended, settings.retention.auditDays);
  const result = { method: run.method, version: run.version, status: run.status, errorCode: run.errorCode, http: run.http, pages: run.pages, robots: run.robots, checks: run.checks };
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE audits SET status = ?, ended_at = ?, result_json = ?, version = ?, expires_at = ? WHERE id = ?", run.status, ended, JSON.stringify(result), run.version, expires, auditId),
    db.prepare("UPDATE domains SET last_checked_at = ?, updated_at = ? WHERE id = ?", ended, ended, domain.id),
  ];
  if (run.status === "COMPLETED" || run.status === "PARTIAL") {
    stmts.push(db.prepare("UPDATE observations SET superseded_at = ? WHERE company_id = ? AND method = 'http-html-v1' AND superseded_at IS NULL", ended, item.company_id));
    for (const ch of run.checks) {
      stmts.push(
        db.prepare(
          `INSERT INTO observations (id, company_id, source_id, audit_id, type, value_json, result, reason, evidence_url, method, observed_at, confidence, verification_status, expires_at, created_at)
           VALUES (?, ?, 'src_audit_http', ?, ?, ?, ?, ?, ?, 'http-html-v1', ?, ?, 'UNVERIFIED', ?, ?)`,
          newId("obs"),
          item.company_id,
          auditId,
          `audit:${ch.code}`,
          JSON.stringify({ label: ch.label, value: ch.value ?? null }),
          ch.result,
          ch.reason.slice(0, 500),
          ch.evidenceUrl,
          ended,
          ch.confidence,
          expires,
          ended,
        ),
      );
    }
  }
  await db.batch(stmts);
  if (run.status === "COMPLETED" || run.status === "PARTIAL") {
    await recalculate(db, settings, item.company_id, null);
    return { kind: "SUCCESS", result: { auditId, status: run.status } };
  }
  if (run.retryable) return { kind: "RETRY", code: run.errorCode ?? "NETWORK", detail: run.http.technicalError ?? "Erreur technique", retryAfterSeconds: run.retryAfterSeconds ?? undefined };
  if (item.attempts >= MAX_ATTEMPTS && (run.errorCode === "NETWORK" || run.errorCode === "TIMEOUT")) {
    // Site connu devenu injoignable : historique conservé, jamais NO_SITE_FOUND.
    await db.run("UPDATE companies SET web_status = 'SITE_UNREACHABLE', web_confidence_reason = 'Site officiel injoignable lors du dernier audit.', web_checked_at = ?, updated_at = ? WHERE id = ? AND web_status = 'OFFICIAL_SITE_FOUND'", ended, ended, item.company_id);
  }
  return { kind: "FINAL", code: run.errorCode ?? "AUDIT_FAILED", detail: run.http.technicalError ?? "Audit impossible" };
}

export async function cancelJob(db: Db, jobId: string) {
  const ts = nowIso();
  const r = await db.batch([
    db.prepare("UPDATE jobs SET cancel_requested = 1, updated_at = ? WHERE id = ? AND state NOT IN ('COMPLETED','FAILED','PARTIAL','CANCELLED')", ts, jobId),
    // Les éléments non démarrés sont annulés ; une requête déjà partie ne peut être annulée.
    db.prepare("UPDATE job_items SET state = 'CANCELLED', updated_at = ? WHERE job_id = ? AND state IN ('PENDING','RETRYABLE_ERROR')", ts, jobId),
  ]);
  await refreshJobState(db, jobId);
  return { cancelledItems: r[1]!.meta.changes ?? 0 };
}

export async function retryJob(db: Db, env: Env, jobId: string) {
  const ts = nowIso();
  const codes = [...RETRYABLE_CODES];
  const r = await db.run(
    `UPDATE job_items SET state = 'PENDING', attempts = 0, next_attempt_at = NULL, updated_at = ?
     WHERE job_id = ? AND (state = 'RETRYABLE_ERROR' OR (state = 'FINAL_ERROR' AND error_code IN (${codes.map(() => "?").join(",")})))`,
    ts,
    jobId,
    ...codes,
  );
  await db.run("UPDATE jobs SET state = 'QUEUED', pause_reason = NULL, cancel_requested = 0, ended_at = NULL, updated_at = ? WHERE id = ? AND state != 'CANCELLED'", ts, jobId);
  if (env.ENRICH_QUEUE && (r.meta.changes ?? 0) > 0) await env.ENRICH_QUEUE.send({ jobId });
  return { requeued: r.meta.changes ?? 0 };
}

export async function resumeJob(db: Db, env: Env, jobId: string) {
  const r = await db.run("UPDATE jobs SET state = 'QUEUED', pause_reason = NULL, updated_at = ? WHERE id = ? AND state = 'PAUSED'", nowIso(), jobId);
  if (!r.meta.changes) throw conflict("JOB_NOT_PAUSED", "Le job n'est pas en pause.");
  if (env.ENRICH_QUEUE) await env.ENRICH_QUEUE.send({ jobId });
  return { resumed: true };
}

export const jobItemsJson = (r: { result_json: string | null }) => json(r.result_json, null);
