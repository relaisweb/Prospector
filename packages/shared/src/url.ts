/**
 * Validation SSRF des URL externes (§10). Toute URL externe est non fiable.
 * Règles : http/https seulement, ports 80/443, pas d'identifiants, pas d'IP privée,
 * réservée, link-local, multicast, ULA, ni nom interne. Le parseur WHATWG normalise
 * déjà les encodages IPv4 ambigus (0x7f.1, 2130706433, 0177.0.0.1) en notation pointée.
 */

export type UrlCheck = { ok: true; url: URL } | { ok: false; code: string; reason: string };

const BLOCKED_TLDS = ["localhost", "local", "internal", "lan", "home", "corp", "intranet", "private", "localdomain", "invalid", "test", "arpa", "onion"];
const BLOCKED_HOSTS = ["metadata", "metadata.google.internal", "instance-data", "kubernetes", "kubernetes.default"];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export function isPublicIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n == null) return false;
  for (const [base, bits] of V4_BLOCKS) {
    const b = ipv4ToInt(base)!;
    const size = 2 ** (32 - bits);
    if (n >= b && n < b + size) return false;
  }
  return true;
}

/** Développe une adresse IPv6 en 8 groupes de 16 bits ; null si invalide. */
function expandIPv6(ip: string): number[] | null {
  let s = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (s.includes("%")) return null; // identifiant de zone
  const v4m = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4m) {
    const n = ipv4ToInt(v4m[1]!);
    if (n == null) return null;
    s = s.slice(0, -v4m[1]!.length) + ((n >>> 16) & 0xffff).toString(16) + ":" + (n & 0xffff).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const h = halves[0] ? halves[0].split(":") : [];
  const t = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - h.length - t.length;
    if (fill < 1) return null;
    groups = [...h, ...Array<string>(fill).fill("0"), ...t];
  } else {
    groups = h;
  }
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

export function isPublicIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return false;
  const first = g[0]!;
  if (g.every((x) => x === 0)) return false; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local (déprécié)
  if ((first & 0xff00) === 0xff00) return false; // multicast
  if (first === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (first === 0x2001 && g[1]! < 0x0200) return false; // 2001::/23 (Teredo, ORCHID…)
  if (first === 0x2002) return false; // 6to4 (IPv4 encapsulée)
  if (first === 0x0064 && g[1] === 0xff9b) return false; // NAT64
  // ::ffff:a.b.c.d et ::a.b.c.d (IPv4 encapsulée) → refus conservateur
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return false;
  if (first === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return false; // discard
  return true;
}

export function isIpLiteral(host: string): "v4" | "v6" | null {
  if (host.startsWith("[")) return "v6";
  if (ipv4ToInt(host) != null) return "v4";
  return null;
}

export function isPublicIp(ip: string): boolean {
  return ip.includes(":") ? isPublicIPv6(ip) : isPublicIPv4(ip);
}

export function checkExternalUrl(raw: string): UrlCheck {
  if (typeof raw !== "string" || raw.length > 2048) return { ok: false, code: "URL_INVALID", reason: "URL absente ou trop longue." };
  if (/[\u0000-\u001f\s\\]/.test(raw.trim())) return { ok: false, code: "URL_AMBIGUOUS", reason: "Caractères ambigus dans l'URL." };
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, code: "URL_INVALID", reason: "URL invalide." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, code: "URL_SCHEME", reason: "Seuls http et https sont permis." };
  if (url.username || url.password) return { ok: false, code: "URL_USERINFO", reason: "Identifiants dans l'URL interdits." };
  if (url.port && url.port !== "80" && url.port !== "443") return { ok: false, code: "URL_PORT", reason: "Seuls les ports 80 et 443 sont permis." };
  const host = url.hostname.replace(/\.$/, "").toLowerCase();
  if (!host) return { ok: false, code: "URL_INVALID", reason: "Hôte manquant." };
  const lit = isIpLiteral(host);
  if (lit === "v4" && !isPublicIPv4(host)) return { ok: false, code: "URL_PRIVATE_IP", reason: "Adresse IP privée ou réservée." };
  if (lit === "v6" && !isPublicIPv6(host)) return { ok: false, code: "URL_PRIVATE_IP", reason: "Adresse IPv6 privée ou réservée." };
  if (lit) return { ok: false, code: "URL_IP_LITERAL", reason: "Les adresses IP littérales ne sont pas auditées ; utiliser un nom de domaine." };
  if (!/^[a-z0-9.-]+$/.test(host) || host.includes("..")) return { ok: false, code: "URL_AMBIGUOUS", reason: "Nom d'hôte non canonique." };
  if (!host.includes(".")) return { ok: false, code: "URL_INTERNAL_NAME", reason: "Nom d'hôte interne (un seul label)." };
  const tld = host.split(".").pop()!;
  if (BLOCKED_TLDS.includes(tld) || BLOCKED_HOSTS.includes(host)) return { ok: false, code: "URL_INTERNAL_NAME", reason: "Nom d'hôte interne ou réservé." };
  if (/^\d+$/.test(tld)) return { ok: false, code: "URL_AMBIGUOUS", reason: "Encodage d'hôte ambigu." };
  return { ok: true, url };
}

/** Normalise un site saisi : ajoute https:// si absent, retire fragment, minuscule l'hôte. */
export function normalizeSiteUrl(input: string): UrlCheck {
  let s = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
  const c = checkExternalUrl(s);
  if (!c.ok) return c;
  c.url.hash = "";
  return c;
}

export function registrableHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}
