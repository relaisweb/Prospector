/**
 * Score de correspondance entreprise/site (§3.3), indicatif sur 100.
 * Distinct du score de priorité. Jamais d'acceptation sur le seul nom.
 */
export interface MatchSignals {
  /** true = nom exact/variante connue trouvé ; false = absent ; null = non évalué. */
  nameMatch?: boolean | null;
  locationMatch?: boolean | null;
  /** true = RBQ/NEQ identique ; false = un identifiant contradictoire a été trouvé. */
  identifierMatch?: boolean | null;
  phoneMatch?: boolean | null;
  tradeMatch?: boolean | null;
  /** Conflit critique (ex. autre entreprise identifiée sur le site). */
  criticalConflict?: boolean | null;
}

export const MATCH_WEIGHTS = { name: 40, location: 20, identifier: 35, phone: 25, trade: 10, contradictionPenalty: 60 } as const;

export type MatchDecision = "STRONG_CANDIDATE" | "HUMAN_REVIEW" | "REJECT";

export interface MatchResult {
  score: number;
  decision: MatchDecision;
  independentSignals: number;
  conflicts: string[];
  lines: { code: string; points: number }[];
}

export function computeMatch(s: MatchSignals): MatchResult {
  const lines: { code: string; points: number }[] = [];
  const conflicts: string[] = [];
  let independent = 0;
  const pos = (code: string, v: boolean | null | undefined, pts: number) => {
    if (v === true) {
      lines.push({ code, points: pts });
      independent += 1;
    }
  };
  pos("NAME", s.nameMatch, MATCH_WEIGHTS.name);
  pos("LOCATION", s.locationMatch, MATCH_WEIGHTS.location);
  pos("IDENTIFIER", s.identifierMatch, MATCH_WEIGHTS.identifier);
  pos("PHONE", s.phoneMatch, MATCH_WEIGHTS.phone);
  pos("TRADE", s.tradeMatch, MATCH_WEIGHTS.trade);
  if (s.identifierMatch === false) {
    lines.push({ code: "IDENTIFIER_CONTRADICTION", points: -MATCH_WEIGHTS.contradictionPenalty });
    conflicts.push("IDENTIFIER_CONTRADICTION");
  }
  if (s.criticalConflict) conflicts.push("CRITICAL_CONFLICT");

  const raw = lines.reduce((a, l) => a + l.points, 0);
  const score = Math.max(0, Math.min(100, raw));

  let decision: MatchDecision;
  const onlyName = independent === 1 && s.nameMatch === true;
  if (score < 50) decision = "REJECT";
  else if (score >= 80 && independent >= 2 && conflicts.length === 0 && !onlyName) decision = "STRONG_CANDIDATE";
  else decision = "HUMAN_REVIEW";
  // Un conflit critique exige une revue même avec un score élevé.
  if (conflicts.length > 0 && decision === "STRONG_CANDIDATE") decision = "HUMAN_REVIEW";
  return { score, decision, independentSignals: independent, conflicts, lines };
}

/** Domaines de plateformes tierces / annuaires / réseaux, jamais considérés comme sites officiels. */
export const NON_OFFICIAL_HOST_SUFFIXES = [
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "tiktok.com",
  "youtube.com",
  "pinterest.com",
  "yelp.com",
  "yelp.ca",
  "pagesjaunes.ca",
  "yellowpages.ca",
  "google.com",
  "goo.gl",
  "maps.app.goo.gl",
  "houzz.com",
  "houzz.fr",
  "homestars.com",
  "soumissionrenovation.ca",
  "411.ca",
  "canada411.ca",
  "indeed.com",
  "rbq.gouv.qc.ca",
  "registreentreprises.quebec",
  "opencorporates.com",
  "kijiji.ca",
  "bbb.org",
];
export const SOCIAL_HOST_SUFFIXES = ["facebook.com", "instagram.com", "linkedin.com", "tiktok.com", "youtube.com", "x.com", "twitter.com"];

function hostMatches(host: string, suffixes: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return suffixes.some((s) => h === s || h.endsWith(`.${s}`));
}
export function isNonOfficialHost(host: string): boolean {
  return hostMatches(host, NON_OFFICIAL_HOST_SUFFIXES);
}
export function isSocialHost(host: string): boolean {
  return hostMatches(host, SOCIAL_HOST_SUFFIXES);
}
