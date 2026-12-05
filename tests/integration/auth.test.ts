import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearJwksCache } from "../../apps/worker/src/security/auth.js";
import { setup, type TestCtx } from "../helpers/env.js";

const TEAM = "relaisweb-test.cloudflareaccess.com";
const AUD = "aud-test-123";
let keyPair: CryptoKeyPair;
let jwk: JsonWebKey;

const b64url = (b: Uint8Array | string) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sign(payload: Record<string, unknown>, kid = "k1") {
  const h = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const p = b64url(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${h}.${p}`)));
  return `${h}.${p}.${b64url(sig)}`;
}
const now = () => Math.floor(Date.now() / 1000);
const good = (o: Record<string, unknown> = {}) => ({ iss: `https://${TEAM}`, aud: [AUD], sub: "sub-1", email: "admin@relaisweb.example", exp: now() + 600, iat: now(), ...o });

let prod: TestCtx;
beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "k1" } as JsonWebKey;
  clearJwksCache();
  prod = await setup(
    { APP_ENV: "production", DEV_AUTH: undefined, CLOUDFLARE_ACCESS_TEAM_DOMAIN: TEAM, CLOUDFLARE_ACCESS_AUD: AUD, ADMIN_ALLOWLIST: "admin@relaisweb.example", SUPPRESSION_HMAC_SECRET: "test-secret" },
    { fetchJwks: async () => ({ keys: [jwk] }) },
  );
  prod.setDeps({ fetchJwks: async () => ({ keys: [jwk] }) });
});
afterAll(async () => prod.dispose());

describe("AC12 — routes privées et mode développement", () => {
  it("sans jeton : 401 sur chaque route privée", async () => {
    for (const p of ["/me", "/companies", "/dashboard", "/reports", "/tasks", "/opportunities", "/offers", "/imports", "/jobs", "/settings", "/exports/companies", "/daily", "/reviews", "/audit-log"]) {
      const r = await prod.call("GET", p);
      expect(r.status, p).toBe(401);
      expect(r.json.error.code).toBe("AUTH_REQUIRED");
      expect(r.json.error.requestId).toBeTruthy();
    }
  });
  it("jeton valide et identité autorisée : 200", async () => {
    const r = await prod.call("GET", "/me", undefined, { "Cf-Access-Jwt-Assertion": await sign(good()) });
    expect(r.status).toBe(200);
    expect(r.json.data.devMode).toBe(false);
    expect(r.headers.get("Strict-Transport-Security")).toContain("max-age");
    expect(r.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
  it("cookie CF_Authorization accepté", async () => {
    expect((await prod.call("GET", "/me", undefined, { Cookie: `CF_Authorization=${await sign(good())}` })).status).toBe(200);
  });
  it("audience, émetteur, expiration, signature, identité", async () => {
    const cases: [Record<string, unknown>, number][] = [
      [good({ aud: ["autre"] }), 401],
      [good({ iss: "https://evil.cloudflareaccess.com" }), 401],
      [good({ exp: now() - 3600 }), 401],
      [good({ email: "intrus@exemple.ca" }), 403],
    ];
    for (const [payload, status] of cases) expect((await prod.call("GET", "/me", undefined, { "Cf-Access-Jwt-Assertion": await sign(payload) })).status).toBe(status);
    const tok = await sign(good());
    const forged = tok.slice(0, -4) + (tok.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect((await prod.call("GET", "/me", undefined, { "Cf-Access-Jwt-Assertion": forged })).status).toBe(401);
    expect((await prod.call("GET", "/me", undefined, { "Cf-Access-Jwt-Assertion": await sign(good(), "inconnu") })).status).toBe(401);
    const none = `${b64url(JSON.stringify({ alg: "none" }))}.${b64url(JSON.stringify(good()))}.`;
    expect((await prod.call("GET", "/me", undefined, { "Cf-Access-Jwt-Assertion": none })).status).toBe(401);
  });
  it("mode développement impossible en production", async () => {
    const bad = await setup({ APP_ENV: "production", DEV_AUTH: "true", CLOUDFLARE_ACCESS_TEAM_DOMAIN: TEAM, CLOUDFLARE_ACCESS_AUD: AUD, ADMIN_ALLOWLIST: "a@b.c" });
    const r = await bad.call("GET", "/me");
    expect(r.status).toBe(500);
    expect(r.json.error.code).toBe("CONFIG_DEV_AUTH_IN_PROD");
    await bad.dispose();
  });
  it("production sans configuration Access : démarrage refusé", async () => {
    const bad = await setup({ APP_ENV: "production", DEV_AUTH: undefined });
    expect((await bad.call("GET", "/me")).json.error.code).toBe("CONFIG_AUTH_MISSING");
    await bad.dispose();
  });
  it("développement hors localhost : pas d'utilisateur fictif", async () => {
    const dev = await setup({ APP_ENV: "development", DEV_AUTH: "true" });
    const res = await (await import("../../apps/worker/src/app.js")).createApp().fetch(new Request("https://prospecteur.exemple.ca/api/v1/me"), dev.env);
    expect(res.status).toBe(401);
    await dev.dispose();
  });
  it("CSRF : mutation sans Origin ou d'une autre origine refusée", async () => {
    const tok = await sign(good());
    const r1 = await prod.call("POST", "/companies", { legalName: "X" }, { Origin: "https://evil.example", "Cf-Access-Jwt-Assertion": tok });
    expect(r1.json.error.code).toBe("CSRF_REJECTED");
    const app = (await import("../../apps/worker/src/app.js")).createApp({ fetchJwks: async () => ({ keys: [jwk] }) });
    const r2 = await app.fetch(new Request("http://localhost:8787/api/v1/companies", { method: "POST", headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": tok }, body: "{}" }), prod.env);
    expect(r2.status).toBe(403);
    const r3 = await prod.call("POST", "/companies", { legalName: "X" }, { "Content-Type": "text/plain", "Cf-Access-Jwt-Assertion": tok });
    expect(r3.status).toBe(415);
  });
  it("erreurs sans pile ni secret", async () => {
    const r = await prod.call("GET", "/companies/inexistant", undefined, { "Cf-Access-Jwt-Assertion": await sign(good()) });
    expect(r.status).toBe(404);
    expect(r.text).not.toMatch(/at .*\.ts|stack|test-secret/);
  });
  it("paramètres : secrets affichés comme configurés, jamais leur valeur", async () => {
    const r = await prod.call("GET", "/settings", undefined, { "Cf-Access-Jwt-Assertion": await sign(good()) });
    expect(r.json.data.secrets.SUPPRESSION_HMAC_SECRET).toBe(true);
    expect(r.text).not.toContain("test-secret");
  });
});

describe("production : secret d'exclusion requis", () => {
  it("exclusion refusée sans SUPPRESSION_HMAC_SECRET", async () => {
    const p = await setup({ APP_ENV: "production", DEV_AUTH: undefined, CLOUDFLARE_ACCESS_TEAM_DOMAIN: TEAM, CLOUDFLARE_ACCESS_AUD: AUD, ADMIN_ALLOWLIST: "admin@relaisweb.example" }, { fetchJwks: async () => ({ keys: [jwk] }) });
    const h = { "Cf-Access-Jwt-Assertion": await sign(good()) };
    const c = await p.call("POST", "/companies", { legalName: "Secret Manquant inc." }, h);
    const r = await p.call("POST", `/companies/${c.json.data.id}/suppressions`, { channel: "ALL", reason: "Test" }, h);
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe("CONFIG_HMAC_MISSING");
    await p.dispose();
  });
});
