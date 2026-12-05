/**
 * Import RBQ : correspondance des champs, validation et normalisation des lignes.
 * Le schéma réel du CSV officiel n'a PAS été inspecté (accès au portail bloqué au
 * moment de l'implémentation). Les alias ci-dessous ne sont que des suggestions ;
 * l'opérateur doit confirmer la correspondance (aperçu / dry-run) avant tout import.
 */
import { normalizeNeq, normalizeRbq, normalizeText, postalPrefix, searchKey } from "./normalize.js";

export const TARGET_FIELDS = [
  "rbq_number",
  "legal_name",
  "trade_name",
  "neq",
  "municipality",
  "region",
  "postal_code",
  "categories",
  "status",
  "source_date",
] as const;
export type TargetField = (typeof TARGET_FIELDS)[number];
export const REQUIRED_FIELDS: TargetField[] = ["rbq_number", "legal_name"];

export const FIELD_LABELS: Record<TargetField, string> = {
  rbq_number: "Numéro de licence RBQ",
  legal_name: "Nom légal",
  trade_name: "Nom commercial",
  neq: "NEQ",
  municipality: "Municipalité",
  region: "Région",
  postal_code: "Code postal (seul le préfixe RTA est conservé)",
  categories: "Sous-catégories",
  status: "Statut de la licence",
  source_date: "Date de la source",
};

/** Alias indicatifs (clé normalisée via searchKey). Jamais appliqués sans confirmation. */
const RAW_ALIASES: Record<TargetField, string[]> = {
  rbq_number: ["numero de licence", "no de licence", "numero licence", "licence", "no licence rbq", "numero de licence rbq", "license number", "licence number"],
  legal_name: ["nom", "nom de l'intervenant", "nom de l'entreprise", "raison sociale", "nom legal", "legal name", "nom de l'entrepreneur"],
  trade_name: ["nom commercial", "autre nom", "autres noms", "trade name", "nom d'affaires"],
  neq: ["neq", "numéro d'entreprise du Québec", "numero entreprise quebec", "no neq"],
  municipality: ["municipalite", "ville", "city", "municipality"],
  region: ["region", "region administrative", "region admin"],
  postal_code: ["code postal", "postal code"],
  categories: ["sous categories", "sous categorie", "categories", "sous categories autorisees", "subcategories"],
  status: ["statut", "statut de la licence", "status"],
  source_date: ["date de mise a jour", "date mise a jour", "date de la donnee", "date"],
};

const ALIASES = Object.fromEntries(
  Object.entries(RAW_ALIASES).map(([k, v]) => [k, v.map((a) => searchKey(a))]),
) as Record<TargetField, string[]>;

/** En-têtes jamais importés par défaut (coordonnées / personnes). Documenté dans docs/data-sources.md. */
const EXCLUDED_HEADER_RE = /(adresse|address|rue|telephone|tel|phone|courriel|email|cellulaire|fax|telecopieur|repondant|prenom|nom du dirigeant|personne|contact)/;

export function normalizeHeader(h: string): string {
  return searchKey(h.replace(/^\uFEFF/, ""));
}

export interface MappingSuggestion {
  mapping: Partial<Record<TargetField, string>>;
  excludedHeaders: string[];
  unmappedHeaders: string[];
}

export function suggestMapping(headers: string[]): MappingSuggestion {
  const mapping: Partial<Record<TargetField, string>> = {};
  const used = new Set<string>();
  const excluded: string[] = [];
  for (const field of TARGET_FIELDS) {
    for (const h of headers) {
      if (used.has(h)) continue;
      if (ALIASES[field].includes(normalizeHeader(h))) {
        mapping[field] = h;
        used.add(h);
        break;
      }
    }
  }
  for (const h of headers) {
    if (!used.has(h) && EXCLUDED_HEADER_RE.test(normalizeHeader(h))) excluded.push(h);
  }
  return { mapping, excludedHeaders: excluded, unmappedHeaders: headers.filter((h) => !used.has(h) && !excluded.includes(h)) };
}

export type MappingCheck = { ok: true } | { ok: false; code: string; message: string };

export function validateMapping(headers: string[], mapping: Partial<Record<TargetField, string>>): MappingCheck {
  for (const f of REQUIRED_FIELDS) {
    if (!mapping[f]) return { ok: false, code: "MAPPING_INCOMPLETE", message: `Champ requis non mappé : ${FIELD_LABELS[f]}.` };
  }
  for (const [f, h] of Object.entries(mapping)) {
    if (h && !headers.includes(h)) return { ok: false, code: "MAPPING_UNKNOWN_HEADER", message: `En-tête « ${h} » (pour ${f}) absent du fichier.` };
    if (h && EXCLUDED_HEADER_RE.test(normalizeHeader(h)) && f !== "postal_code") {
      return { ok: false, code: "MAPPING_EXCLUDED_HEADER", message: `En-tête « ${h} » exclu par défaut (coordonnées/personnes).` };
    }
  }
  return { ok: true };
}

export interface RbqCategory {
  code: string;
  label: string | null;
}

export interface RbqRecord {
  rowNumber: number;
  rbqNumber: string;
  rbqNumberSource: string;
  neq: string | null;
  neqSource: string | null;
  legalName: string;
  tradeName: string | null;
  municipality: string | null;
  region: string | null;
  postalPrefix: string | null;
  categories: RbqCategory[];
  status: string | null;
  sourceDate: string | null;
}

export type RowResult = { ok: true; record: RbqRecord } | { ok: false; rowNumber: number; code: string; detail: string };

/** Extrait les sous-catégories « 1.1.1 Libellé ; 4.2 Libellé ». Aucune supposition de libellé. */
export function parseCategories(raw: string | null | undefined): RbqCategory[] {
  const text = normalizeText(raw);
  if (!text) return [];
  const out: RbqCategory[] = [];
  for (const part of text.split(/[;|\n]+/)) {
    const m = /^\s*(\d{1,2}(?:\.\d{1,2}){0,3}[A-Za-z]?)\s*[-–:)]?\s*(.*)$/.exec(part);
    if (m) out.push({ code: m[1]!, label: normalizeText(m[2]) || null });
  }
  const seen = new Set<string>();
  return out.filter((c) => (seen.has(c.code) ? false : (seen.add(c.code), true))).slice(0, 50);
}

function isoDate(raw: string | null | undefined): string | null {
  const t = normalizeText(raw);
  if (!t) return null;
  const m = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const m2 = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(t);
  if (m2) return `${m2[3]}-${m2[2]}-${m2[1]}`;
  return null;
}

/** Masque une valeur pour les rapports d'erreurs (aucune donnée superflue). */
export function redact(value: string | null | undefined): string {
  const t = normalizeText(value);
  if (!t) return "∅";
  if (t.length <= 3) return "***";
  return `${t.slice(0, 2)}***(${t.length})`;
}

export function normalizeRow(row: Record<string, string>, mapping: Partial<Record<TargetField, string>>, rowNumber: number): RowResult {
  const get = (f: TargetField) => (mapping[f] ? (row[mapping[f]!] ?? "") : "");
  const rbqSource = normalizeText(get("rbq_number"));
  const rbq = normalizeRbq(rbqSource);
  if (!rbqSource) return { ok: false, rowNumber, code: "RBQ_MISSING", detail: "Numéro de licence absent." };
  if (!rbq) return { ok: false, rowNumber, code: "RBQ_INVALID", detail: `Numéro de licence invalide (${redact(rbqSource)}).` };
  const legalName = normalizeText(get("legal_name"));
  if (!legalName) return { ok: false, rowNumber, code: "NAME_MISSING", detail: "Nom légal absent." };
  if (legalName.length > 300) return { ok: false, rowNumber, code: "NAME_TOO_LONG", detail: "Nom légal trop long." };
  const neqSource = normalizeText(get("neq")) || null;
  const neq = normalizeNeq(neqSource);
  if (neqSource && !neq) return { ok: false, rowNumber, code: "NEQ_INVALID", detail: `NEQ invalide (${redact(neqSource)}).` };
  const trade = normalizeText(get("trade_name")) || null;
  return {
    ok: true,
    record: {
      rowNumber,
      rbqNumber: rbq,
      rbqNumberSource: rbqSource,
      neq,
      neqSource,
      legalName,
      tradeName: trade && searchKey(trade) !== searchKey(legalName) ? trade.slice(0, 300) : null,
      municipality: normalizeText(get("municipality")).slice(0, 120) || null,
      region: normalizeText(get("region")).slice(0, 120) || null,
      postalPrefix: postalPrefix(get("postal_code")),
      categories: parseCategories(get("categories")),
      status: normalizeText(get("status")).slice(0, 60) || null,
      sourceDate: isoDate(get("source_date")),
    },
  };
}

/** Détecte le séparateur (virgule, point-virgule, tabulation) sur la ligne d'en-tête. */
export function detectDelimiter(firstLine: string): "," | ";" | "\t" {
  let inQ = false;
  const counts = { ",": 0, ";": 0, "\t": 0 };
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && (ch === "," || ch === ";" || ch === "\t")) counts[ch] += 1;
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","]) return "\t";
  return ",";
}

/** Détecte l'encodage : BOM UTF-8, UTF-8 valide, sinon windows-1252 (Latin-1 étendu). */
export function detectEncoding(sample: Uint8Array): "utf-8" | "windows-1252" {
  if (sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) return "utf-8";
  // Tronquer une éventuelle séquence UTF-8 coupée en fin d'échantillon.
  let end = sample.length;
  for (let i = Math.max(0, end - 4); i < end; i++) {
    const b = sample[i]!;
    if (b >= 0xc0) {
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
      if (i + need > end) end = i;
      break;
    }
  }
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(sample.subarray(0, end));
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

/** Liste de métiers (clé → libellé). La correspondance sous-catégorie RBQ → métier est configurée par l'admin. */
export const TRADES: Record<string, string> = {
  entrepreneur_general: "Entrepreneur général",
  couvreur: "Couvreur",
  electricien: "Électricien",
  plombier: "Plombier",
  excavation: "Excavation",
  renovation: "Rénovation",
  isolation: "Isolation",
  peinture: "Peinture",
  portes_fenetres: "Portes et fenêtres",
  patios: "Patios",
  amenagement_paysager: "Aménagement paysager",
};

/** Métier principal à partir des sous-catégories et de la correspondance configurée. Aucune supposition. */
export function tradeFromCategories(codes: string[], mapping: Record<string, string>): string | null {
  for (const c of codes) if (mapping[c]) return mapping[c]!;
  return null;
}
