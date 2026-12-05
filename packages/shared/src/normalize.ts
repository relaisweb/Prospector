/**
 * Normalisation des textes et identifiants.
 * Invariant : les identifiants (RBQ, NEQ, codes postaux) restent des chaînes ;
 * les zéros initiaux sont préservés.
 */

/** Unicode NFC + espaces compactés + trim. Conserve accents et casse. */
export function normalizeText(value: string | null | undefined): string {
  if (value == null) return "";
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Clé de recherche : minuscules sans accents ni ponctuation (pour recherche seulement). */
export function searchKey(value: string | null | undefined): string {
  return normalizeText(value)
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const LEGAL_SUFFIXES = [
  "inc",
  "incorporee",
  "ltee",
  "limitee",
  "ltd",
  "llc",
  "senc",
  "s e n c",
  "enr",
  "enregistree",
  "corp",
  "corporation",
  "cie",
];

/** Clé de comparaison de raisons sociales : retire suffixes juridiques courants. */
export function companyNameKey(value: string | null | undefined): string {
  let key = ` ${searchKey(value)} `;
  for (const suffix of LEGAL_SUFFIXES) key = key.replace(new RegExp(` ${suffix} `, "g"), " ");
  return key.replace(/\s+/g, " ").trim();
}

/**
 * Numéro de licence RBQ : on conserve uniquement les chiffres (le format affiché
 * peut contenir des tirets, ex. 1234-5678-01). Retourne null si invalide.
 * Le nombre de chiffres attendu n'a pas été vérifié sur le fichier officiel :
 * on accepte 8 à 12 chiffres et on conserve la valeur source à part.
 */
export function normalizeRbq(value: string | null | undefined): string | null {
  const raw = normalizeText(value);
  if (!raw) return null;
  if (!/^[\d\s.-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 12) return null;
  return digits;
}

/** NEQ québécois : 10 chiffres. Retourne null si absent ou invalide. */
export function normalizeNeq(value: string | null | undefined): string | null {
  const raw = normalizeText(value);
  if (!raw) return null;
  if (!/^[\d\s-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length === 10 ? digits : null;
}

/** Code postal canadien → préfixe RTA (3 caractères) ; jamais l'adresse complète. */
export function postalPrefix(value: string | null | undefined): string | null {
  const compact = normalizeText(value).toUpperCase().replace(/\s/g, "");
  const match = /^([A-Z]\d[A-Z])(\d[A-Z]\d)?$/.exec(compact);
  return match ? match[1]! : null;
}

/** Téléphone nord-américain → E.164 (+1XXXXXXXXXX) ; null si non reconnu. */
export function normalizePhone(value: string | null | undefined): string | null {
  const raw = normalizeText(value);
  if (!raw) return null;
  const withoutExt = raw.split(/(?:ext\.?|poste|#|x)\s*\d+$/i)[0] ?? raw;
  let digits = withoutExt.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return null;
  return `+1${digits}`;
}

export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `${m[1]} ${m[2]}-${m[3]}` : e164;
}

/** Courriel générique : minuscules, validation simple. Ne devine jamais un courriel. */
export function normalizeEmail(value: string | null | undefined): string | null {
  const raw = normalizeText(value).toLowerCase();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(raw)) return null;
  return raw;
}

/** Échappe %, _ et \ pour une clause LIKE ... ESCAPE '\'. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
