/** Recalcul explicite du score de priorité à partir des preuves en base. */
import { computePriority, nowIso, searchKey, signalsFromChecks, isOlderThanDays, type PriorityInput, type PriorityResult, type WebStatus, type CheckResult } from "@rwp/shared";
import type { Db } from "../db/index.js";
import { bool, json } from "../db/index.js";
import { notFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { type Settings, weightsOf } from "./settings.js";

interface CompanyRow {
  id: string;
  municipality: string | null;
  region: string | null;
  primary_trade: string | null;
  web_status: WebStatus;
  web_status_validated: number;
  residential_confirmed: number | null;
  recent_project_confirmed: number | null;
  recent_activity_confirmed: number | null;
  major_defect_confirmed: number | null;
}

export async function buildPriorityInput(db: Db, settings: Settings, companyId: string): Promise<{ input: PriorityInput; staleAudit: boolean }> {
  const c = await db.first<CompanyRow>("SELECT * FROM companies WHERE id = ? AND deleted_at IS NULL", companyId);
  if (!c) throw notFound("Entreprise");
  const [licenses, contacts, audit] = await Promise.all([
    db.all<{ source_status: string }>("SELECT source_status FROM licenses WHERE company_id = ?", companyId),
    db.all<{ type: string; business_verified: number; status: string }>("SELECT type, business_verified, status FROM contacts WHERE company_id = ?", companyId),
    db.first<{ result_json: string; started_at: string }>(
      `SELECT a.result_json, a.started_at FROM audits a JOIN domains d ON d.id = a.domain_id
       WHERE a.company_id = ? AND d.status = 'VALIDATED' AND a.status IN ('COMPLETED','PARTIAL')
       ORDER BY a.started_at DESC LIMIT 1`,
      companyId,
    ),
  ]);
  const t = settings.targets;
  const muniKeys = t.municipalities.map(searchKey);
  const regionKeys = t.regions.map(searchKey);
  let zone: boolean | null = null;
  if (c.municipality || c.region) {
    zone = (!!c.municipality && muniKeys.includes(searchKey(c.municipality))) || (!!c.region && regionKeys.includes(searchKey(c.region)));
  }
  const active = contacts.filter((x) => x.status === "ACTIVE" && x.business_verified === 1);
  const checks = audit ? json<{ checks?: { code: string; result: CheckResult }[] }>(audit.result_json, {}).checks ?? [] : null;
  return {
    staleAudit: !!audit && isOlderThanDays(audit.started_at, settings.retention.auditDays),
    input: {
      webStatus: c.web_status,
      webStatusValidated: c.web_status_validated === 1,
      audit: checks ? signalsFromChecks(checks) : null,
      majorDefectConfirmed: bool(c.major_defect_confirmed),
      tradeTargeted: c.primary_trade ? t.trades.includes(c.primary_trade) : null,
      zoneTargeted: zone,
      residentialConfirmed: bool(c.residential_confirmed),
      // Licence active au dernier instantané : inconnu (pas faux) si aucune licence ou « à vérifier ».
      licenseActive: licenses.some((l) => l.source_status === "ACTIVE") ? true : null,
      recentProjectConfirmed: bool(c.recent_project_confirmed),
      recentActivityConfirmed: bool(c.recent_activity_confirmed),
      phoneConfirmed: active.some((x) => x.type === "PHONE") ? true : null,
      extraChannelConfirmed: active.some((x) => x.type === "EMAIL" || x.type === "FORM") ? true : null,
    },
  };
}

export async function recalculate(db: Db, settings: Settings, companyId: string, actorId: string | null): Promise<PriorityResult> {
  const { input, staleAudit } = await buildPriorityInput(db, settings, companyId);
  const result = computePriority(input, weightsOf(settings));
  if (staleAudit) {
    result.provisional = true;
    result.provisionalReasons.push(`Audit de plus de ${settings.retention.auditDays} jours : revalidation requise`);
  }
  const ts = nowIso();
  await db.batch([
    db.prepare(
      "INSERT INTO score_history (id, company_id, rules_version, score, provisional, breakdown_json, evidence_coverage, calculated_at, calculated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      newId("scr"),
      companyId,
      result.version,
      result.score,
      result.provisional,
      JSON.stringify({ ...result, input }),
      result.evidenceCoverage,
      ts,
      actorId,
    ),
    db.prepare(
      "UPDATE companies SET score_current = ?, score_version = ?, score_provisional = ?, priority = ?, evidence_coverage = ?, updated_at = ? WHERE id = ?",
      result.score,
      result.version,
      result.provisional,
      result.priority,
      result.evidenceCoverage,
      ts,
      companyId,
    ),
  ]);
  return result;
}
