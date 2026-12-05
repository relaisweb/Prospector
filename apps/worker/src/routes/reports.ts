/** Tableau de bord, file « Ma journée » et indicateurs (§11). Données réelles par défaut. */
import { Hono } from "hono";
import { addDays, buildCallScript, computeMrr, median, nowIso, rate, schemas, shiftDay, torontoDay, torontoDayStartUtc, type PriorityResult } from "@rwp/shared";
import { z } from "zod";
import { json, type Db } from "../db/index.js";
import { query } from "../lib/validate.js";
import type { AppBindings } from "../types.js";
import { queueEligibility } from "../services/eligibility.js";
import { loadSettings } from "../services/settings.js";

export const reportsRoutes = new Hono<AppBindings>();

const demoFlag = (scope: string) => (scope === "demo" ? 1 : 0);

async function scalar(db: Db, sql: string, ...params: unknown[]): Promise<number> {
  const r = await db.first<{ n: number | null }>(sql, ...params);
  return r?.n ?? 0;
}

// ---------------------------------------------------------------- Tableau de bord
reportsRoutes.get("/dashboard", async (c) => {
  const q = query(c, z.object({ scope: z.enum(["real", "demo"]).default("real") }));
  const db = c.get("db");
  const d = demoFlag(q.scope);
  const now = nowIso();
  const todayEnd = torontoDayStartUtc(shiftDay(torontoDay(now), 1));
  const monthStart = torontoDayStartUtc(`${torontoDay(now).slice(0, 8)}01`);
  const [companies, verified, reviews, excluded, webStatus, lastImport, stages, dueTasks, overdue, oneTime, subs, jobsRunning, spend, queueCandidates] = await Promise.all([
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE deleted_at IS NULL AND is_demo = ?", d),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE deleted_at IS NULL AND is_demo = ? AND verified_at IS NOT NULL", d),
    scalar(db, "SELECT COUNT(*) AS n FROM review_items r JOIN companies c ON c.id = r.company_id WHERE r.status = 'OPEN' AND c.is_demo = ?", d),
    scalar(db, "SELECT COUNT(DISTINCT s.company_id) AS n FROM suppressions s JOIN companies c ON c.id = s.company_id WHERE s.active = 1 AND s.channel = 'ALL' AND c.is_demo = ?", d),
    db.all("SELECT web_status, web_status_validated, COUNT(*) AS n FROM companies WHERE deleted_at IS NULL AND is_demo = ? GROUP BY web_status, web_status_validated", d),
    db.first("SELECT id, status, started_at, finished_at, source_date, snapshot_type, counters_json FROM imports WHERE is_demo = ? ORDER BY started_at DESC LIMIT 1", d),
    db.all("SELECT o.stage, COUNT(*) AS n FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE c.is_demo = ? GROUP BY o.stage", d),
    db.all(
      `SELECT t.id, t.title, t.due_at, t.channel, t.company_id, t.version, c.legal_name, c.trade_name FROM tasks t LEFT JOIN companies c ON c.id = t.company_id
       WHERE t.status = 'OPEN' AND t.due_at < ? AND COALESCE(c.is_demo, 0) = ? ORDER BY t.due_at LIMIT 10`,
      todayEnd,
      d,
    ),
    scalar(db, "SELECT COUNT(*) AS n FROM tasks t LEFT JOIN companies c ON c.id = t.company_id WHERE t.status = 'OPEN' AND t.due_at < ? AND COALESCE(c.is_demo, 0) = ?", now, d),
    scalar(db, "SELECT COALESCE(SUM(o.one_time_cents), 0) AS n FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE o.stage = 'WON' AND o.signed_at >= ? AND c.is_demo = ?", monthStart, d),
    db.all<{ monthly_cents: number | null; subscription_start: string | null; subscription_end: string | null }>(
      "SELECT o.monthly_cents, o.subscription_start, o.subscription_end FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE o.stage = 'WON' AND c.is_demo = ?",
      d,
    ),
    scalar(db, "SELECT COUNT(*) AS n FROM jobs WHERE state IN ('QUEUED','RUNNING','PAUSED')"),
    scalar(db, "SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)), 0) AS n FROM api_usage WHERE month = ? AND state IN ('RESERVED','COMMITTED','UNCERTAIN')", torontoDay(now).slice(0, 7)),
    scalar(
      db,
      `SELECT COUNT(*) AS n FROM companies c WHERE c.deleted_at IS NULL AND c.is_demo = ? AND c.verified_at IS NOT NULL AND c.score_provisional = 0 AND c.license_doubtful = 0
         AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.company_id = c.id AND s.active = 1 AND s.channel = 'ALL')`,
      d,
    ),
  ]);
  const mrr = computeMrr(subs.map((s) => ({ monthlyCents: s.monthly_cents, subscriptionStart: s.subscription_start, subscriptionEnd: s.subscription_end })), now);
  return c.json({
    data: {
      scope: q.scope,
      timezone: "America/Toronto",
      generatedAt: now,
      companies: { total: companies, verified, openReviews: reviews, excluded, queueCandidates },
      webStatus,
      lastImport: lastImport ? { ...lastImport, counters: json((lastImport as { counters_json: string }).counters_json, {}) } : null,
      funnel: stages,
      tasks: { dueToday: dueTasks, overdue },
      revenue: { oneTimeSignedThisMonthCents: oneTime, mrrCents: mrr, arrCents: mrr * 12, note: "Contrats signés, hors taxes ; ce ne sont ni des encaissements ni du chiffre d'affaires comptable. ARR non garanti." },
      jobs: { active: jobsRunning, monthSpendMicros: spend },
    },
  });
});

// ---------------------------------------------------------------- Ma journée
reportsRoutes.get("/daily", async (c) => {
  const q = query(c, z.object({ scope: z.enum(["all", "real", "demo"]).default("all") }));
  const db = c.get("db");
  const settings = await loadSettings(db, c.env);
  const size = settings.daily.size;
  const now = nowIso();
  const todayEnd = torontoDayStartUtc(shiftDay(torontoDay(now), 1));
  const scopeSql = q.scope === "all" ? "" : `AND c.is_demo = ${q.scope === "demo" ? 1 : 0}`;
  // Présélection SQL (conditions simples), puis contrôle complet côté serveur.
  const candidates = await db.all<{ id: string }>(
    `SELECT c.id FROM companies c WHERE c.deleted_at IS NULL ${scopeSql} AND c.verified_at IS NOT NULL AND c.score_provisional = 0 AND c.license_doubtful = 0
       AND COALESCE(c.score_current, 0) >= ?
       AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.company_id = c.id AND s.active = 1 AND s.channel = 'ALL')
       AND NOT EXISTS (SELECT 1 FROM opportunities o WHERE o.company_id = c.id AND o.stage NOT IN ('NEW','TO_REVIEW','READY'))
       AND NOT EXISTS (SELECT 1 FROM review_items r WHERE r.company_id = c.id AND r.status = 'OPEN' AND r.kind IN ('ID_CONFLICT','HOMONYM','MANUAL_DUPLICATE'))
       -- Condition nécessaire (non suffisante) d'un canal autorisé : contact professionnel vérifié et actif.
       AND EXISTS (SELECT 1 FROM contacts ct WHERE ct.company_id = c.id AND ct.business_verified = 1 AND ct.status = 'ACTIVE' AND ct.type IN ('PHONE','EMAIL'))
     ORDER BY c.score_current DESC, c.id LIMIT ?`,
    settings.daily.minScore,
    size * 3,
  );
  const queue: unknown[] = [];
  // Contrôle complet (mêmes règles que la fiche), évalué en parallèle ; l'ordre du score est conservé.
  const checks = await Promise.all(candidates.map((cand) => queueEligibility(db, settings, cand.id)));
  for (const [i, cand] of candidates.entries()) {
    if (queue.length >= size) break;
    if (!checks[i]!.eligible) continue;
    const [company, phone, site, score, findings] = await Promise.all([
      db.first<Record<string, unknown>>("SELECT id, legal_name, trade_name, municipality, region, primary_trade, web_status, web_status_validated, web_confidence, web_confidence_reason, web_checked_at, score_current, priority, evidence_coverage, is_demo FROM companies WHERE id = ?", cand.id),
      db.first<{ value_normalized: string }>("SELECT value_normalized FROM contacts WHERE company_id = ? AND type = 'PHONE' AND business_verified = 1 AND status = 'ACTIVE' LIMIT 1", cand.id),
      db.first<{ normalized_url: string }>("SELECT normalized_url FROM domains WHERE company_id = ? AND kind = 'WEBSITE' AND status = 'VALIDATED' LIMIT 1", cand.id),
      db.first<{ breakdown_json: string }>("SELECT breakdown_json FROM score_history WHERE company_id = ? ORDER BY calculated_at DESC LIMIT 1", cand.id),
      db.all<{ id: string; value_json: string }>(
        "SELECT o.id, o.value_json FROM observations o WHERE o.company_id = ? AND o.method = 'http-html-v1' AND o.result = 'FAIL' AND o.superseded_at IS NULL AND o.confidence IN ('HIGH','MEDIUM') LIMIT 3",
        cand.id,
      ),
    ]);
    const breakdown = score ? json<PriorityResult | null>(score.breakdown_json, null) : null;
    const reasons = (breakdown?.lines ?? []).filter((l) => l.points > 0).map((l) => `${l.label} (+${l.points})`);
    queue.push({
      company,
      phone: phone?.value_normalized ?? null,
      website: site?.normalized_url ?? null,
      reasons,
      script: buildCallScript({
        companyName: String(company?.trade_name || company?.legal_name),
        municipality: company?.municipality as string | null,
        webStatus: company?.web_status as "UNCHECKED",
        webStatusValidated: company?.web_status_validated === 1,
        verifiedFindings: findings.map((f) => ({ observationId: f.id, label: json<{ label?: string }>(f.value_json, {}).label ?? "constat" })),
        senderName: settings.sender.businessName,
      }),
    });
  }
  const tasks = await db.all(
    `SELECT t.*, c.legal_name, c.trade_name, c.is_demo, (t.due_at < ?) AS overdue FROM tasks t LEFT JOIN companies c ON c.id = t.company_id
     WHERE t.status = 'OPEN' AND t.due_at < ? ORDER BY t.due_at LIMIT 50`,
    now,
    todayEnd,
  );
  return c.json({ data: { size, queue, tasks, callWindow: { start: settings.compliance.callWindowStart, end: settings.compliance.callWindowEnd }, generatedAt: now } });
});

// ---------------------------------------------------------------- Indicateurs
reportsRoutes.get("/reports", async (c) => {
  const q = query(c, schemas.ReportsQuery);
  const db = c.get("db");
  const d = demoFlag(q.scope);
  const now = nowIso();
  const toDay = q.to ?? torontoDay(now);
  const fromDay = q.from ?? torontoDay(addDays(now, -30));
  const from = torontoDayStartUtc(fromDay);
  const to = torontoDayStartUtc(shiftDay(toDay, 1));
  const atDay = q.at ?? toDay;
  const at = torontoDayStartUtc(shiftDay(atDay, 1));

  // Qualité des données (état courant, sauf « importées/vérifiées » qui sont des événements datés).
  const [imported, verifiedInPeriod, noSiteValidated, noSiteUnvalidated, officialSites, webErrors, pendingReview, targeted, exploitable, reviewedCandidates, rejectedCandidates] = await Promise.all([
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND origin IN ('IMPORT') AND created_at >= ? AND created_at < ?", d, from, to),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND verified_at >= ? AND verified_at < ?", d, from, to),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND deleted_at IS NULL AND web_status = 'NO_SITE_FOUND' AND web_status_validated = 1", d),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND deleted_at IS NULL AND web_status = 'NO_SITE_FOUND' AND web_status_validated = 0", d),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND deleted_at IS NULL AND web_status = 'OFFICIAL_SITE_FOUND' AND web_status_validated = 1", d),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND deleted_at IS NULL AND web_status IN ('ERROR','SITE_UNREACHABLE')", d),
    scalar(db, "SELECT COUNT(*) AS n FROM review_items r JOIN companies c ON c.id = r.company_id WHERE r.status = 'OPEN' AND c.is_demo = ?", d),
    scalar(db, "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND deleted_at IS NULL AND (searches_done > 0 OR web_status != 'UNCHECKED')", d),
    scalar(
      db,
      "SELECT COUNT(*) AS n FROM companies WHERE is_demo = ? AND deleted_at IS NULL AND web_status_validated = 1 AND web_status IN ('OFFICIAL_SITE_FOUND','SOCIAL_ONLY','NO_SITE_FOUND')",
      d,
    ),
    scalar(db, "SELECT COUNT(*) AS n FROM domains dm JOIN companies c ON c.id = dm.company_id WHERE c.is_demo = ? AND dm.proposed_by IN ('mock','brave') AND dm.status IN ('VALIDATED','REJECTED')", d),
    scalar(db, "SELECT COUNT(*) AS n FROM domains dm JOIN companies c ON c.id = dm.company_id WHERE c.is_demo = ? AND dm.proposed_by IN ('mock','brave') AND dm.status = 'REJECTED'", d),
  ]);

  // Funnel par cohorte : opportunités créées dans la période.
  const cohort = await db.all<{ id: string; stage: string; created_at: string; first_contacted_at: string | null; first_response_at: string | null; signed_at: string | null; primary_trade: string | null; region: string | null }>(
    `SELECT o.id, o.stage, o.created_at, o.first_contacted_at, o.first_response_at, o.signed_at, c.primary_trade, c.region
     FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE c.is_demo = ? AND o.created_at >= ? AND o.created_at < ?`,
    d,
    from,
    to,
  );
  const reached = await db.all<{ opportunity_id: string; to_stage: string }>(
    `SELECT DISTINCT e.opportunity_id, e.to_stage FROM opportunity_events e JOIN opportunities o ON o.id = e.opportunity_id JOIN companies c ON c.id = o.company_id
     WHERE c.is_demo = ? AND o.created_at >= ? AND o.created_at < ?`,
    d,
    from,
    to,
  );
  const reachedBy = new Map<string, Set<string>>();
  for (const r of reached) reachedBy.set(r.to_stage, (reachedBy.get(r.to_stage) ?? new Set()).add(r.opportunity_id));
  const contacted = cohort.filter((o) => o.first_contacted_at).length;
  const responded = cohort.filter((o) => o.first_contacted_at && o.first_response_at).length;
  const won = cohort.filter((o) => o.stage === "WON").length;
  const daysToSign = cohort.filter((o) => o.stage === "WON" && o.signed_at).map((o) => (Date.parse(o.signed_at!) - Date.parse(o.created_at)) / 86_400_000);
  const proposals = await db.all<{ status: string }>(
    "SELECT p.status FROM proposals p JOIN opportunities o ON o.id = p.opportunity_id JOIN companies c ON c.id = o.company_id WHERE c.is_demo = ? AND p.created_at >= ? AND p.created_at < ?",
    d,
    from,
    to,
  );
  const decided = proposals.filter((p) => p.status === "ACCEPTED" || p.status === "REFUSED").length;
  const accepted = proposals.filter((p) => p.status === "ACCEPTED").length;

  const [activities, tasksDone, tasksOverdue, signedOneTime, subs, apiCost] = await Promise.all([
    db.all("SELECT a.type, COUNT(*) AS n FROM activities a JOIN companies c ON c.id = a.company_id WHERE c.is_demo = ? AND a.occurred_at >= ? AND a.occurred_at < ? GROUP BY a.type", d, from, to),
    scalar(db, "SELECT COUNT(*) AS n FROM tasks t LEFT JOIN companies c ON c.id = t.company_id WHERE COALESCE(c.is_demo,0) = ? AND t.status = 'DONE' AND t.completed_at >= ? AND t.completed_at < ?", d, from, to),
    scalar(db, "SELECT COUNT(*) AS n FROM tasks t LEFT JOIN companies c ON c.id = t.company_id WHERE COALESCE(c.is_demo,0) = ? AND t.status = 'OPEN' AND t.due_at < ?", d, now),
    scalar(db, "SELECT COALESCE(SUM(o.one_time_cents),0) AS n FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE c.is_demo = ? AND o.stage = 'WON' AND o.signed_at >= ? AND o.signed_at < ?", d, from, to),
    db.all<{ monthly_cents: number | null; subscription_start: string | null; subscription_end: string | null }>(
      "SELECT o.monthly_cents, o.subscription_start, o.subscription_end FROM opportunities o JOIN companies c ON c.id = o.company_id WHERE c.is_demo = ? AND o.stage = 'WON'",
      d,
    ),
    // Les coûts API ne sont pas rattachés à une portée démo/réelle : le mode démo n'engage aucune dépense.
    scalar(db, "SELECT COALESCE(SUM(COALESCE(actual_cost_micros, reserved_cost_micros)),0) AS n FROM api_usage WHERE state IN ('COMMITTED','UNCERTAIN') AND occurred_at >= ? AND occurred_at < ?", from, to),
  ]);
  const mrr = computeMrr(subs.map((s) => ({ monthlyCents: s.monthly_cents, subscriptionStart: s.subscription_start, subscriptionEnd: s.subscription_end })), at);
  const byKey = (key: "primary_trade" | "region") => {
    const m = new Map<string, { opportunities: number; contacted: number; won: number }>();
    for (const o of cohort) {
      const k = o[key] ?? "Inconnu";
      const v = m.get(k) ?? { opportunities: 0, contacted: 0, won: 0 };
      v.opportunities += 1;
      if (o.first_contacted_at) v.contacted += 1;
      if (o.stage === "WON") v.won += 1;
      m.set(k, v);
    }
    return [...m.entries()].map(([k, v]) => ({ key: k, ...v }));
  };
  const stagesOrder = ["NEW", "TO_REVIEW", "READY", "CONTACTED", "INTERESTED", "DEMO_PLANNED", "DEMO_PRESENTED", "QUOTE_SENT", "WON", "LOST"];
  return c.json({
    data: {
      period: { from: fromDay, to: toDay, timezone: "America/Toronto", scope: q.scope, mrrAt: atDay },
      dataQuality: {
        imported,
        verifiedInPeriod,
        noSiteValidated,
        noSiteUnvalidated,
        officialSites,
        webErrors,
        pendingReview,
        coverage: { value: rate(exploitable, targeted), numerator: exploitable, denominator: targeted, definition: "Entreprises recherchées avec résultat exploitable validé / entreprises ciblées (recherchées)" },
        falsePositiveRate: { value: rate(rejectedCandidates, reviewedCandidates), numerator: rejectedCandidates, denominator: reviewedCandidates, sampleSize: reviewedCandidates, definition: "Candidats automatiques rejetés / candidats revus" },
      },
      funnel: {
        cohortSize: cohort.length,
        stages: stagesOrder.map((s) => ({ stage: s, reached: s === "NEW" ? cohort.length : (reachedBy.get(s)?.size ?? 0) })),
        responseRate: { value: rate(responded, contacted), numerator: responded, denominator: contacted, definition: "Opportunités avec réponse / opportunités contactées (cohorte)" },
        signRate: { value: rate(won, contacted), numerator: won, denominator: contacted, definition: "Gagnées / opportunités contactées (cohorte)" },
        proposalConversion: { value: rate(accepted, decided), numerator: accepted, denominator: decided, definition: "Propositions acceptées / propositions avec décision (créées dans la période)" },
        medianDaysToSign: median(daysToSign),
      },
      activity: { byType: activities, tasksDone, tasksOverdue },
      revenue: { signedOneTimeCents: signedOneTime, mrrCents: mrr, arrCents: mrr * 12, note: "Contrats signés hors taxes ; ni encaissements, ni bénéfice, ni chiffre d'affaires comptable. ARR = MRR × 12, non garanti." },
      costs: { apiMicros: apiCost, perVerifiedProspectMicros: verifiedInPeriod ? Math.round(apiCost / verifiedInPeriod) : null, definition: "Coûts API enregistrés / prospects vérifiés dans la période" },
      byTrade: byKey("primary_trade"),
      byRegion: byKey("region"),
    },
  });
});
