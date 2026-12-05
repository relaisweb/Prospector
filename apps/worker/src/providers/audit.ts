/** AuditProvider http-html-v1 : audit HTTP/HTML léger, sans Lighthouse, sans archivage HTML. */
import {
  analyzeHtml,
  AUDIT_LIMITS,
  AUDIT_METHOD,
  AUDIT_USER_AGENT,
  AUDIT_VERSION,
  evaluateChecks,
  isAllowedByRobots,
  pickInternalPages,
  type AuditCheck,
  type HttpOutcome,
  type PageFacts,
} from "@rwp/shared";
import type { Deps } from "../types.js";
import { FetchFailure, safeFetch } from "./safe-fetch.js";

export interface AuditRun {
  method: string;
  version: number;
  status: "COMPLETED" | "PARTIAL" | "BLOCKED" | "FAILED";
  retryable: boolean;
  retryAfterSeconds: number | null;
  errorCode: string | null;
  http: HttpOutcome;
  pages: { url: string; status: number | null; likelyDynamic: boolean | null; truncated: boolean }[];
  robots: { checked: boolean; allowed: boolean; note: string };
  checks: AuditCheck[];
}

const HTML_TYPES = /text\/html|application\/xhtml\+xml/i;

function retryAfter(h: Headers): number | null {
  const v = h.get("Retry-After");
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.min(Math.max(n, 1), 86_400);
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.min(Math.max(Math.round((d - Date.now()) / 1000), 1), 86_400) : null;
}

export async function runHttpAudit(siteUrl: string, deps: Deps): Promise<AuditRun> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const base = new URL(siteUrl);
  const run: AuditRun = {
    method: AUDIT_METHOD,
    version: AUDIT_VERSION,
    status: "COMPLETED",
    retryable: false,
    retryAfterSeconds: null,
    errorCode: null,
    http: { finalUrl: null, status: null, httpsAttempted: false, httpsWorked: false, technicalError: null, responseMs: null },
    pages: [],
    robots: { checked: false, allowed: true, note: "" },
    checks: [],
  };
  const done = (pages: PageFacts[]) => {
    run.checks = evaluateChecks(run.http, pages);
    return run;
  };

  // 1. robots.txt (RFC 9309 : 4xx = autorisé ; 5xx/erreur = interdit par prudence).
  let robotsText: string | null = null;
  try {
    const r = await safeFetch(`https://${base.hostname}/robots.txt`, deps, { maxBytes: 500_000, accept: "text/plain", allowedTypes: /text\/plain|text\/html|octet-stream/i });
    run.robots.checked = true;
    if (r.status === 429) {
      run.status = "FAILED";
      run.retryable = true;
      run.retryAfterSeconds = retryAfter(r.headers) ?? 60;
      run.errorCode = "RATE_LIMITED";
      run.http.technicalError = "429 Too Many Requests";
      return done([]);
    }
    if (r.status >= 500) {
      run.robots = { checked: true, allowed: false, note: `robots.txt indisponible (${r.status}) : audit suspendu par prudence.` };
    } else if (r.status >= 200 && r.status < 300) {
      robotsText = r.body;
    } else {
      run.robots.note = `robots.txt absent (${r.status}).`;
    }
  } catch (e) {
    const f = e as FetchFailure;
    if (f.code === "SSRF_BLOCKED") {
      run.status = "BLOCKED";
      run.errorCode = "SSRF_BLOCKED";
      run.http.technicalError = `URL refusée : ${f.message}`;
      return done([]);
    }
    // robots.txt injoignable en HTTPS : on tentera la page en HTTP ensuite ; prudence si tout échoue.
    run.robots.note = `robots.txt non récupéré (${f.code}).`;
  }
  if (!run.robots.allowed) {
    run.status = "BLOCKED";
    run.errorCode = "ROBOTS_UNAVAILABLE";
    run.http.technicalError = run.robots.note;
    return done([]);
  }
  const allowed = (path: string) => (robotsText ? isAllowedByRobots(robotsText, AUDIT_USER_AGENT, path) : true);
  const homePath = base.pathname || "/";
  if (!allowed(homePath)) {
    run.robots = { checked: true, allowed: false, note: "Accueil interdit par robots.txt." };
    run.status = "BLOCKED";
    run.errorCode = "ROBOTS_DISALLOWED";
    run.http.technicalError = "Interdit par robots.txt";
    return done([]);
  }

  // 2. Accueil : HTTPS d'abord, puis HTTP si HTTPS échoue au niveau réseau.
  const pages: PageFacts[] = [];
  let home: Awaited<ReturnType<typeof safeFetch>> | null = null;
  run.http.httpsAttempted = true;
  try {
    home = await safeFetch(`https://${base.hostname}${homePath}${base.search}`, deps, { allowedTypes: HTML_TYPES });
    run.http.httpsWorked = home.finalUrl.startsWith("https://") && home.status < 400;
  } catch (e) {
    const f = e as FetchFailure;
    if (f.code === "SSRF_BLOCKED") {
      run.status = "BLOCKED";
      run.errorCode = "SSRF_BLOCKED";
      run.http.technicalError = f.message;
      return done([]);
    }
    if (f.code === "NETWORK" || f.code === "TIMEOUT") {
      try {
        home = await safeFetch(`http://${base.hostname}${homePath}${base.search}`, deps, { allowedTypes: HTML_TYPES });
      } catch (e2) {
        const f2 = e2 as FetchFailure;
        run.status = "FAILED";
        run.retryable = f2.code === "TIMEOUT" || f2.code === "NETWORK";
        run.errorCode = f2.code;
        run.http.technicalError = f2.message;
        return done([]);
      }
    } else {
      run.status = "FAILED";
      run.errorCode = f.code;
      run.http.technicalError = f.message;
      return done([]);
    }
  }
  run.http.finalUrl = home.finalUrl;
  run.http.status = home.status;
  run.http.responseMs = home.ms;
  run.pages.push({ url: home.finalUrl, status: home.status, likelyDynamic: null, truncated: home.truncated });
  if (home.status === 429 || home.status === 403 || home.status >= 500) {
    run.status = "FAILED";
    run.retryable = home.status !== 403;
    run.retryAfterSeconds = home.status === 429 ? (retryAfter(home.headers) ?? 60) : null;
    run.errorCode = home.status === 403 ? "FORBIDDEN" : home.status === 429 ? "RATE_LIMITED" : "UPSTREAM_5XX";
    run.http.technicalError = `HTTP ${home.status}`;
    return done([]);
  }
  if (home.status >= 400) return done([]);
  const homeFacts = analyzeHtml(home.body, home.finalUrl);
  run.pages[0]!.likelyDynamic = homeFacts.likelyDynamic;
  pages.push(homeFacts);

  // 3. Pages internes pertinentes (max 3 pages au total), séquentielles (1 requête à la fois).
  for (const u of pickInternalPages(homeFacts, AUDIT_LIMITS.maxPages - 1)) {
    const path = new URL(u).pathname;
    if (!allowed(path)) continue;
    await sleep(500);
    try {
      const r = await safeFetch(u, deps, { allowedTypes: HTML_TYPES });
      run.pages.push({ url: r.finalUrl, status: r.status, likelyDynamic: null, truncated: r.truncated });
      if (r.status === 429) {
        run.status = "PARTIAL";
        break;
      }
      if (r.status >= 200 && r.status < 300) {
        const f = analyzeHtml(r.body, r.finalUrl);
        run.pages[run.pages.length - 1]!.likelyDynamic = f.likelyDynamic;
        pages.push(f);
      }
    } catch {
      run.status = "PARTIAL";
    }
  }
  return done(pages);
}
