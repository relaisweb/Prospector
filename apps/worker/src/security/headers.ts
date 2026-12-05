/** Entêtes de sécurité, protection CSRF (Origin) et limite de charge utile. */
import type { MiddlewareHandler } from "hono";
import { ApiError } from "../lib/errors.js";
import type { AppBindings } from "../types.js";

export const MAX_BODY_BYTES = 1_048_576;

export function securityHeaders(h: Headers, production: boolean): void {
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "no-referrer");
  h.set("X-Frame-Options", "DENY");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  if (production) h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
}

/** Mutations : Origin doit correspondre à l'origine de la requête (ou APP_BASE_URL). */
export const csrfMiddleware: MiddlewareHandler<AppBindings> = async (c, next) => {
  const m = c.req.method;
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return next();
  const reqOrigin = new URL(c.req.url).origin;
  const allowed = new Set([reqOrigin]);
  if (c.env.APP_BASE_URL) {
    try {
      allowed.add(new URL(c.env.APP_BASE_URL).origin);
    } catch {
      /* ignoré */
    }
  }
  const origin = c.req.header("Origin");
  const fetchSite = c.req.header("Sec-Fetch-Site");
  if (origin ? !allowed.has(origin) : fetchSite !== "same-origin") {
    throw new ApiError(403, "CSRF_REJECTED", "Origine de la requête refusée.");
  }
  const ct = c.req.header("Content-Type") ?? "";
  if (m !== "DELETE" && !ct.toLowerCase().startsWith("application/json")) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type application/json requis.");
  const len = Number(c.req.header("Content-Length") ?? "0");
  if (len > MAX_BODY_BYTES) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Charge utile trop volumineuse (1 Mio max).");
  return next();
};
