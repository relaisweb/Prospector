/**
 * HMAC des coordonnées pour la liste d'exclusion. Un hachage n'anonymise pas une donnée :
 * HMAC avec secret séparé, accès restreint. En production, l'absence de secret bloque l'action.
 */
import type { Env } from "../env.js";
import { isProduction } from "../env.js";
import { ApiError } from "../lib/errors.js";

const DEV_FALLBACK = "dev-only-not-a-secret-do-not-use-in-production";

export async function hmacHex(env: Env, value: string): Promise<string> {
  let secret = env.SUPPRESSION_HMAC_SECRET;
  if (!secret) {
    if (isProduction(env)) throw new ApiError(503, "CONFIG_HMAC_MISSING", "SUPPRESSION_HMAC_SECRET manquant : action refusée.");
    secret = DEV_FALLBACK;
  }
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
