/**
 * Authentification : Cloudflare Access (JWT RS256 vérifié côté serveur : signature JWKS,
 * audience, émetteur, expiration) + liste d'identités autorisées. Aucun login maison.
 * Mode développement : utilisateur fictif explicite, uniquement si APP_ENV=development,
 * DEV_AUTH=true ET requête sur localhost. Impossible à activer en production.
 */
import type { Context, MiddlewareHandler } from "hono";
import { nowIso } from "@rwp/shared";
import type { Db } from "../db/index.js";
import type { Env } from "../env.js";
import { ApiError } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import type { AppBindings, AppUser, Deps } from "../types.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const DEV_USER_SUBJECT = "dev-local-user";
export const DEV_USER_EMAIL = "dev@localhost.invalid";

export function devModeAllowed(env: Env, url: URL): boolean {
  return env.APP_ENV === "development" && env.DEV_AUTH === "true" && LOCAL_HOSTS.has(url.hostname);
}

/** Vérifie la configuration au démarrage de chaque requête. */
export function assertSafeConfig(env: Env): void {
  if (env.APP_ENV === "production") {
    if (env.DEV_AUTH === "true") throw new ApiError(500, "CONFIG_DEV_AUTH_IN_PROD", "Configuration refusée : le mode développement est interdit en production.");
    if (!env.CLOUDFLARE_ACCESS_TEAM_DOMAIN || !env.CLOUDFLARE_ACCESS_AUD || !env.ADMIN_ALLOWLIST) {
      throw new ApiError(503, "CONFIG_AUTH_MISSING", "Configuration Cloudflare Access incomplète : démarrage refusé.");
    }
  }
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface JwtPayload {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
  sub?: string;
  email?: string;
  common_name?: string;
}

let jwksCache: { url: string; keys: JsonWebKey[]; at: number } | null = null;

async function getJwks(url: string, deps: Deps): Promise<JsonWebKey[]> {
  if (jwksCache && jwksCache.url === url && Date.now() - jwksCache.at < 10 * 60_000) return jwksCache.keys;
  const data = deps.fetchJwks
    ? await deps.fetchJwks(url)
    : ((await (await fetch(url, { cf: { cacheTtl: 600 } } as RequestInit)).json()) as { keys: JsonWebKey[] });
  jwksCache = { url, keys: data.keys ?? [], at: Date.now() };
  return jwksCache.keys;
}
export const clearJwksCache = () => {
  jwksCache = null;
};

export async function verifyAccessJwt(token: string, env: Env, deps: Deps, now = Date.now()): Promise<JwtPayload> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new ApiError(401, "AUTH_INVALID", "Jeton invalide.");
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let payload: JwtPayload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h)));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(p)));
  } catch {
    throw new ApiError(401, "AUTH_INVALID", "Jeton invalide.");
  }
  if (header.alg !== "RS256") throw new ApiError(401, "AUTH_INVALID", "Algorithme non accepté.");
  const team = env.CLOUDFLARE_ACCESS_TEAM_DOMAIN!.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const issuer = `https://${team}`;
  const keys = await getJwks(`${issuer}/cdn-cgi/access/certs`, deps);
  const jwk = keys.find((k) => (k as { kid?: string }).kid === header.kid);
  if (!jwk) throw new ApiError(401, "AUTH_INVALID", "Clé de signature inconnue.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!valid) throw new ApiError(401, "AUTH_INVALID", "Signature invalide.");
  const nowS = Math.floor(now / 1000);
  if (payload.iss !== issuer) throw new ApiError(401, "AUTH_INVALID", "Émetteur invalide.");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.CLOUDFLARE_ACCESS_AUD)) throw new ApiError(401, "AUTH_INVALID", "Audience invalide.");
  if (!payload.exp || payload.exp < nowS - 30) throw new ApiError(401, "AUTH_EXPIRED", "Jeton expiré.");
  if (payload.nbf && payload.nbf > nowS + 30) throw new ApiError(401, "AUTH_INVALID", "Jeton pas encore valide.");
  return payload;
}

function tokenFrom(c: Context): string | null {
  const h = c.req.header("Cf-Access-Jwt-Assertion");
  if (h) return h;
  const cookie = c.req.header("Cookie") ?? "";
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie);
  return m ? m[1]! : null;
}

async function upsertUser(db: Db, subject: string, email: string): Promise<AppUser> {
  const existing = await db.first<{ id: string; email: string; role: "ADMIN" | "SALES"; active: number }>(
    "SELECT id, email, role, active FROM users WHERE access_subject = ?",
    subject,
  );
  if (existing) {
    if (!existing.active) throw new ApiError(403, "USER_DISABLED", "Utilisateur désactivé.");
    return { id: existing.id, email: existing.email, role: existing.role, dev: false };
  }
  const id = newId("usr");
  const ts = nowIso();
  await db.run(
    "INSERT INTO users (id, access_subject, email, role, active, created_at, updated_at) VALUES (?, ?, ?, 'ADMIN', 1, ?, ?) ON CONFLICT(access_subject) DO NOTHING",
    id,
    subject,
    email,
    ts,
    ts,
  );
  const row = await db.first<{ id: string; role: "ADMIN" | "SALES" }>("SELECT id, role FROM users WHERE access_subject = ?", subject);
  return { id: row!.id, email, role: row!.role, dev: false };
}

export const authMiddleware: MiddlewareHandler<AppBindings> = async (c, next) => {
  const env = c.env;
  assertSafeConfig(env);
  const db = c.get("db");
  const url = new URL(c.req.url);
  if (devModeAllowed(env, url)) {
    const u = await upsertUser(db, DEV_USER_SUBJECT, DEV_USER_EMAIL);
    c.set("user", { ...u, dev: true });
    return next();
  }
  if (!env.CLOUDFLARE_ACCESS_TEAM_DOMAIN || !env.CLOUDFLARE_ACCESS_AUD) {
    throw new ApiError(401, "AUTH_REQUIRED", "Authentification requise (Cloudflare Access non configuré).");
  }
  const token = tokenFrom(c);
  if (!token) throw new ApiError(401, "AUTH_REQUIRED", "Authentification requise.");
  const payload = await verifyAccessJwt(token, env, c.get("deps"));
  const identity = (payload.email ?? payload.common_name ?? "").toLowerCase();
  const allow = (env.ADMIN_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!identity || !allow.includes(identity)) throw new ApiError(403, "FORBIDDEN_IDENTITY", "Identité non autorisée.");
  const u = await upsertUser(db, payload.sub ?? identity, identity);
  c.set("user", u);
  return next();
};

export const requireAdmin: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.get("user").role !== "ADMIN") throw new ApiError(403, "FORBIDDEN_ROLE", "Action réservée à l'administrateur.");
  return next();
};
