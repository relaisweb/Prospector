/**
 * Score de priorité commerciale (0–100), déterministe et versionné (§4.2).
 * Invariants :
 *  - un champ inconnu (null/undefined) vaut 0 point et n'est jamais converti en constat défavorable ;
 *  - NO_SITE_FOUND / SOCIAL_ONLY ne comptent que s'ils ont été validés par une personne ;
 *  - pas de cumul « aucun site » + points d'audit ;
 *  - le score est un ordre de travail, pas une probabilité de vente.
 */
import type { CheckResult, PriorityLetter, WebStatus } from "../constants.js";

export interface PriorityWeights {
  version: number;
  need: {
    noSiteValidated: number;
    socialOnlyValidated: number;
    httpsMissing: number;
    viewportMissing: number;
    ctaMissing: number;
    formMissing: number;
    infoMissing: number;
    majorDefectConfirmed: number;
    max: number;
  };
  fit: { tradeTargeted: number; zoneTargeted: number; residentialConfirmed: number; max: number };
  activity: { licenseActive: number; recentProject: number; recentActivity: number; max: number };
  reach: { phoneConfirmed: number; extraChannelConfirmed: number; max: number };
}

export const DEFAULT_WEIGHTS: PriorityWeights = {
  version: 1,
  need: {
    noSiteValidated: 50,
    socialOnlyValidated: 45,
    httpsMissing: 10,
    viewportMissing: 8,
    ctaMissing: 10,
    formMissing: 10,
    infoMissing: 7,
    majorDefectConfirmed: 5,
    max: 50,
  },
  fit: { tradeTargeted: 15, zoneTargeted: 5, residentialConfirmed: 5, max: 25 },
  activity: { licenseActive: 5, recentProject: 5, recentActivity: 5, max: 15 },
  reach: { phoneConfirmed: 7, extraChannelConfirmed: 3, max: 10 },
};

/** Résultats d'audit pertinents pour le score ; absent = inconnu. */
export interface AuditSignals {
  https?: CheckResult;
  viewport?: CheckResult;
  cta?: CheckResult;
  form?: CheckResult;
  servicesContactInfo?: CheckResult;
}

export interface PriorityInput {
  webStatus: WebStatus;
  webStatusValidated: boolean;
  /** Présent seulement si un audit complété existe pour le site officiel validé. */
  audit?: AuditSignals | null;
  majorDefectConfirmed?: boolean | null;
  tradeTargeted?: boolean | null;
  zoneTargeted?: boolean | null;
  residentialConfirmed?: boolean | null;
  licenseActive?: boolean | null;
  recentProjectConfirmed?: boolean | null;
  recentActivityConfirmed?: boolean | null;
  phoneConfirmed?: boolean | null;
  extraChannelConfirmed?: boolean | null;
}

export type ScoreComponent = "need" | "fit" | "activity" | "reach";

export interface ScoreLine {
  component: ScoreComponent;
  code: string;
  label: string;
  points: number;
  /** KNOWN = preuve présente ; UNKNOWN = donnée manquante (0 point, sans pénalité). */
  status: "KNOWN" | "UNKNOWN";
}

export interface PriorityResult {
  version: number;
  score: number;
  priority: PriorityLetter;
  components: Record<ScoreComponent, number>;
  lines: ScoreLine[];
  /** Pourcentage (0–100) des signaux pour lesquels une preuve existe. */
  evidenceCoverage: number;
  provisional: boolean;
  provisionalReasons: string[];
}

export function priorityLetter(score: number): PriorityLetter {
  if (score >= 80) return "A";
  if (score >= 60) return "B";
  if (score >= 40) return "C";
  return "D";
}

function known(v: boolean | null | undefined): v is boolean {
  return v === true || v === false;
}

export function computePriority(input: PriorityInput, w: PriorityWeights = DEFAULT_WEIGHTS): PriorityResult {
  const lines: ScoreLine[] = [];
  const reasons: string[] = [];
  let signalsKnown = 0;
  let signalsTotal = 0;

  const add = (component: ScoreComponent, code: string, label: string, value: boolean | null | undefined, pts: number) => {
    signalsTotal += 1;
    if (known(value)) signalsKnown += 1;
    lines.push({ component, code, label, points: value === true ? pts : 0, status: known(value) ? "KNOWN" : "UNKNOWN" });
  };

  // --- Besoin web ---
  signalsTotal += 1;
  const ws = input.webStatus;
  if (ws === "NO_SITE_FOUND" && input.webStatusValidated) {
    signalsKnown += 1;
    lines.push({ component: "need", code: "NO_SITE_VALIDATED", label: "Aucun site identifié (validé)", points: w.need.noSiteValidated, status: "KNOWN" });
  } else if (ws === "SOCIAL_ONLY" && input.webStatusValidated) {
    signalsKnown += 1;
    lines.push({ component: "need", code: "SOCIAL_ONLY_VALIDATED", label: "Présence sociale seulement (validée)", points: w.need.socialOnlyValidated, status: "KNOWN" });
  } else if (ws === "OFFICIAL_SITE_FOUND" && input.webStatusValidated && input.audit) {
    signalsKnown += 1;
    const a = input.audit;
    const auditLine = (code: string, label: string, r: CheckResult | undefined, pts: number) => {
      signalsTotal += 1;
      if (r === "PASS" || r === "FAIL" || r === "NOT_APPLICABLE") signalsKnown += 1;
      lines.push({ component: "need", code, label, points: r === "FAIL" ? pts : 0, status: r && r !== "UNKNOWN" ? "KNOWN" : "UNKNOWN" });
    };
    auditLine("HTTPS_MISSING", "Absence de HTTPS confirmée", a.https, w.need.httpsMissing);
    auditLine("VIEWPORT_MISSING", "Absence de balise viewport constatée", a.viewport, w.need.viewportMissing);
    auditLine("CTA_MISSING", "Absence d'appel à l'action constatée", a.cta, w.need.ctaMissing);
    auditLine("FORM_MISSING", "Absence de formulaire/chemin de soumission constatée", a.form, w.need.formMissing);
    auditLine("INFO_MISSING", "Manque d'informations services/contact constaté", a.servicesContactInfo, w.need.infoMissing);
    add("need", "MAJOR_DEFECT", "Défaut important confirmé manuellement", input.majorDefectConfirmed, w.need.majorDefectConfirmed);
  } else {
    lines.push({ component: "need", code: "NEED_UNKNOWN", label: "Besoin web non documenté (0 provisoire)", points: 0, status: "UNKNOWN" });
    if (ws === "NO_SITE_FOUND" || ws === "SOCIAL_ONLY") reasons.push("Statut web à valider par une personne");
    else if (ws === "OFFICIAL_SITE_FOUND" && !input.webStatusValidated) reasons.push("Site officiel à valider");
    else if (ws === "OFFICIAL_SITE_FOUND") reasons.push("Audit du site officiel manquant");
    else reasons.push(`Statut web ${ws} : revue nécessaire`);
  }

  // --- Adéquation ---
  add("fit", "TRADE_TARGETED", "Métier dans la cible", input.tradeTargeted, w.fit.tradeTargeted);
  add("fit", "ZONE_TARGETED", "Zone cible", input.zoneTargeted, w.fit.zoneTargeted);
  add("fit", "RESIDENTIAL", "Clientèle résidentielle confirmée", input.residentialConfirmed, w.fit.residentialConfirmed);

  // --- Activité (aucune déduction si non observée) ---
  add("activity", "LICENSE_ACTIVE", "Licence active au dernier instantané", input.licenseActive, w.activity.licenseActive);
  add("activity", "RECENT_PROJECT", "Réalisation récente confirmée (≤ 12 mois)", input.recentProjectConfirmed, w.activity.recentProject);
  add("activity", "RECENT_ACTIVITY", "Activité commerciale récente confirmée", input.recentActivityConfirmed, w.activity.recentActivity);

  // --- Joignabilité (ne vaut jamais consentement) ---
  add("reach", "PHONE_CONFIRMED", "Téléphone professionnel confirmé", input.phoneConfirmed, w.reach.phoneConfirmed);
  add("reach", "EXTRA_CHANNEL", "Canal professionnel supplémentaire confirmé", input.extraChannelConfirmed, w.reach.extraChannelConfirmed);

  const sum = (c: ScoreComponent) => lines.filter((l) => l.component === c).reduce((s, l) => s + l.points, 0);
  const components = {
    need: Math.min(sum("need"), w.need.max),
    fit: Math.min(sum("fit"), w.fit.max),
    activity: Math.min(sum("activity"), w.activity.max),
    reach: Math.min(sum("reach"), w.reach.max),
  };
  const score = Math.max(0, Math.min(100, components.need + components.fit + components.activity + components.reach));
  const evidenceCoverage = signalsTotal === 0 ? 0 : Math.round((signalsKnown / signalsTotal) * 100);

  return {
    version: w.version,
    score,
    priority: priorityLetter(score),
    components,
    lines,
    evidenceCoverage,
    provisional: reasons.length > 0,
    provisionalReasons: reasons,
  };
}
