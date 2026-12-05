/**
 * Récupération sûre d'URL externes (SSRF, §10).
 * - Validation de chaque URL et de chaque redirection (max 3), résolution DNS vérifiée ;
 * - jamais de cookies, Authorization ni entêtes internes ;
 * - corps limité (1 Mio, mesuré après décompression), délai 10 s.
 * Limite connue : le Worker ne peut pas épingler l'IP résolue pour la connexion (DNS rebinding
 * résiduel). En production, l'egress Cloudflare n'atteint pas un réseau privé ; voir ADR-004.
 */
import { AUDIT_LIMITS, AUDIT_USER_AGENT, checkExternalUrl, isPublicIp } from "@rwp/shared";
import type { Deps } from "../types.js";

export class FetchFailure extends Error {
  constructor(
    public code: "SSRF_BLOCKED" | "DNS_FAILED" | "TIMEOUT" | "NETWORK" | "TOO_MANY_REDIRECTS" | "TOO_LARGE" | "BAD_CONTENT_TYPE",
    message: string,
    /** true si aucune requête n'est partie vers l'hôte (aucun coût, aucun effet). */
    public notSent = false,
  ) {
    super(message);
  }
}

export interface SafeResponse {
  status: number;
  finalUrl: string;
  headers: Headers;
  body: string;
  truncated: boolean;
  ms: number;
  redirects: number;
}

export async function dohResolve(host: string): Promise<string[]> {
  const ips: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: "application/dns-json" } });
    if (!r.ok) throw new FetchFailure("DNS_FAILED", `Résolution DNS impossible (${r.status}).`, true);
    const j = (await r.json()) as { Answer?: { type: number; data: string }[] };
    for (const a of j.Answer ?? []) if (a.type === 1 || a.type === 28) ips.push(a.data);
  }
  return ips;
}

export async function assertPublicHost(host: string, deps: Deps): Promise<void> {
  let ips: string[];
  try {
    ips = await (deps.resolveDns ?? dohResolve)(host);
  } catch (e) {
    if (e instanceof FetchFailure) throw e;
    throw new FetchFailure("DNS_FAILED", "Résolution DNS impossible.", true);
  }
  if (ips.length === 0) throw new FetchFailure("DNS_FAILED", "Aucune adresse DNS.", true);
  const bad = ips.find((ip) => !isPublicIp(ip));
  if (bad) throw new FetchFailure("SSRF_BLOCKED", "Le nom résout vers une adresse privée ou réservée.", true);
}

async function readLimited(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(value.subarray(0, value.byteLength - (total - maxBytes)));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return { text: new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(buf), truncated };
}

export async function safeFetch(
  rawUrl: string,
  deps: Deps,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number; accept?: string; allowedTypes?: RegExp } = {},
): Promise<SafeResponse> {
  const maxBytes = opts.maxBytes ?? AUDIT_LIMITS.maxBytes;
  const timeoutMs = opts.timeoutMs ?? AUDIT_LIMITS.timeoutMs;
  const maxRedirects = opts.maxRedirects ?? AUDIT_LIMITS.maxRedirects;
  const doFetch = deps.auditFetch ?? ((r: Request) => fetch(r));
  let url = rawUrl;
  const started = Date.now();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = checkExternalUrl(url);
    if (!check.ok) throw new FetchFailure("SSRF_BLOCKED", check.reason, true);
    await assertPublicHost(check.url.hostname, deps);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(
        new Request(check.url.toString(), {
          method: "GET",
          redirect: "manual",
          signal: ctrl.signal,
          headers: { "User-Agent": AUDIT_USER_AGENT, Accept: opts.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "Accept-Language": "fr-CA,fr;q=0.9,en;q=0.5" },
        }),
      );
    } catch (e) {
      clearTimeout(timer);
      if ((e as Error).name === "AbortError" || ctrl.signal.aborted) throw new FetchFailure("TIMEOUT", "Délai dépassé (10 s).");
      throw new FetchFailure("NETWORK", "Erreur réseau ou TLS.");
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("Location")) {
      clearTimeout(timer);
      await res.body?.cancel();
      url = new URL(res.headers.get("Location")!, check.url).toString();
      if (hop === maxRedirects) throw new FetchFailure("TOO_MANY_REDIRECTS", "Trop de redirections.");
      continue;
    }
    try {
      const ct = res.headers.get("Content-Type") ?? "";
      if (opts.allowedTypes && res.status < 300 && ct && !opts.allowedTypes.test(ct)) {
        await res.body?.cancel();
        throw new FetchFailure("BAD_CONTENT_TYPE", `Type de contenu non analysé (${ct.slice(0, 40)}).`);
      }
      const { text, truncated } = await readLimited(res, maxBytes);
      return { status: res.status, finalUrl: check.url.toString(), headers: res.headers, body: text, truncated, ms: Date.now() - started, redirects: hop };
    } catch (e) {
      if (e instanceof FetchFailure) throw e;
      if (ctrl.signal.aborted) throw new FetchFailure("TIMEOUT", "Délai dépassé (10 s).");
      throw new FetchFailure("NETWORK", "Erreur de lecture.");
    } finally {
      clearTimeout(timer);
    }
  }
  throw new FetchFailure("TOO_MANY_REDIRECTS", "Trop de redirections.");
}
