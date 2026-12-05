/**
 * Données de DÉMONSTRATION (fictives, marquées is_demo) dans la base D1 locale de `wrangler dev`.
 *   npm run seed            → refuse si des données démo existent déjà
 *   npm run seed -- --reset → supprime d'abord les données démo (jamais les données réelles)
 * Passe par l'API (mêmes validations que l'interface). Aucun appel réseau : les audits utilisent
 * les pages fixtures du dépôt (marqués is_fixture), domaines réservés example.com, téléphones 555-01xx fictifs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { createApp } from "../../apps/worker/src/app.js";
import type { Env } from "../../apps/worker/src/env.js";
import type { Deps } from "../../apps/worker/src/types.js";
import { buildBatches, dryRun, inspectFile } from "../import-rbq/lib.js";
import { FIXTURE_MAPPING } from "../import-rbq/make-fixture.js";

const ROOT = join(import.meta.dirname, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "rbq-synthetique-100.csv");
const SITE = join(ROOT, "tests", "fixtures", "site");
const BASE = "http://localhost:8787";
const reset = process.argv.includes("--reset");

const page = (f: string) => new Response(readFileSync(join(SITE, f), "utf8"), { headers: { "Content-Type": "text/html; charset=utf-8" } });
const deps: Deps = {
  sleep: async () => {},
  auditIsFixture: true,
  // Aucune résolution DNS réelle : adresse publique fixe, aucune connexion n'est ouverte.
  resolveDns: async () => ["93.184.216.34"],
  auditFetch: async (req) => {
    const u = new URL(req.url);
    if (u.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /prive\n", { headers: { "Content-Type": "text/plain" } });
    if (u.pathname === "/") return page(u.hostname.startsWith("demo-7") ? "spa.html" : "home.html");
    if (u.pathname === "/services") return page("services.html");
    if (u.pathname === "/contact") return page("contact.html");
    return new Response("introuvable", { status: 404 });
  },
};

const proxy = await getPlatformProxy<Env>({ configPath: join(ROOT, "wrangler.jsonc"), persist: true });
const env = { ...proxy.env, APP_ENV: "development", DEV_AUTH: "true" } as Env;
delete (env as Partial<Env>).ASSETS;
const app = createApp(deps);
const db = proxy.env.DB;

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const init: RequestInit = { method, headers: { Origin: BASE, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.fetch(new Request(`${BASE}/api/v1${path}`, init), env);
  const json = (await res.json().catch(() => null)) as any;
  if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json?.error ?? json)}`);
  return json.data;
}

try {
  const tables = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='companies'").first();
  if (!tables) throw new Error("Base locale non migrée : lancez d'abord « npm run db:migrate:local ».");
  const existing = await db.prepare("SELECT COUNT(*) AS n FROM companies WHERE is_demo = 1").first<{ n: number }>();
  if (existing!.n > 0 && !reset) {
    console.log(`${existing!.n} entreprises démo déjà présentes. Utilisez « npm run seed -- --reset » pour les recréer.`);
    process.exit(0);
  }
  if (reset) {
    // Uniquement les données démo ; les données réelles ne sont jamais touchées.
    const demo = "SELECT id FROM companies WHERE is_demo = 1";
    await db.batch([
      db.prepare(`DELETE FROM api_usage WHERE job_item_id IN (SELECT id FROM job_items WHERE company_id IN (${demo}))`),
      db.prepare(`DELETE FROM job_items WHERE company_id IN (${demo})`),
      db.prepare("DELETE FROM jobs WHERE id NOT IN (SELECT DISTINCT job_id FROM job_items)"),
      db.prepare(`DELETE FROM suppressions WHERE company_id IN (${demo})`),
      db.prepare(`DELETE FROM review_items WHERE company_id IN (${demo}) OR related_company_id IN (${demo})`),
      db.prepare("DELETE FROM companies WHERE is_demo = 1"),
      db.prepare("DELETE FROM imports WHERE is_demo = 1"),
    ]);
    console.log("Données démo supprimées.");
  }

  // 1. Import du CSV synthétique (en-têtes hypothétiques) comme import démo.
  const info = await inspectFile(FIXTURE);
  const report = await dryRun(FIXTURE, info, FIXTURE_MAPPING);
  const imp = await call("POST", "/imports", {
    fileName: "rbq-synthetique-100.csv",
    checksum: info.sha256,
    snapshotType: "PARTIAL",
    sourceDate: "2026-11-30",
    sourceLicense: "Données synthétiques de démonstration",
    mapping: FIXTURE_MAPPING,
    expectedRows: report.rows,
    expectedBatches: report.batches,
    isDemo: true,
    idempotencyKey: `seed-demo-${info.sha256.slice(0, 16)}-${Date.now()}`,
  });
  for await (const b of buildBatches(FIXTURE, info, FIXTURE_MAPPING)) await call("POST", `/imports/${imp.id}/batches`, b);
  await call("POST", `/imports/${imp.id}/complete`, { confirmFullSnapshot: false });
  console.log(`Import démo : ${report.validRows} lignes valides, ${report.errorRows} erreurs signalées.`);

  // 2. Fiches enrichies manuellement (sans revue ouverte), ordre déterministe.
  const list: any[] = await call("GET", "/companies?scope=demo&sort=name&review=no&limit=40");
  const picked = list.slice(0, 12);
  const trades = ["couvreur", "renovation", "electricien", "plombier", "excavation", "peinture", "isolation", "patios", "portes_fenetres", "amenagement_paysager", "entrepreneur_general", "couvreur"];
  const get = async (id: string) => (await call("GET", `/companies/${id}`)).company;
  for (const [i, c] of picked.entries()) {
    const cur = await get(c.id);
    await call("PATCH", `/companies/${c.id}`, {
      version: cur.version,
      reason: "Données de démonstration",
      primaryTrade: trades[i],
      residentialConfirmed: i % 3 !== 2,
      recentActivityConfirmed: i % 2 === 0,
      recentProjectConfirmed: i % 4 === 0 ? true : null,
      verified: i < 9,
    });
    await call("POST", `/companies/${c.id}/contacts`, { type: "PHONE", value: `418555${String(100 + i).padStart(4, "0")}`, label: "Bureau (fictif)", businessVerified: true });
    if (i < 4) {
      await call("POST", `/companies/${c.id}/observations`, { type: "SEARCH_PERFORMED", value: "Démo : 3 requêtes manuelles, aucun site officiel trouvé.", confidence: "MEDIUM", verified: true });
      const v = await get(c.id);
      await call("PATCH", `/companies/${c.id}`, { version: v.version, reason: "Démo : statut validé après recherche manuelle", webStatus: "NO_SITE_FOUND", webStatusValidated: true, webConfidence: "MEDIUM", webConfidenceReason: "3 requêtes manuelles documentées" });
    } else if (i < 8) {
      await call("POST", `/companies/${c.id}/domains`, {
        url: `https://demo-${i}.example.com/`,
        evidenceNote: "Démo : licence RBQ et téléphone identiques affichés sur le site",
        signals: { nameMatch: true, identifierMatch: true, phoneMatch: true, locationMatch: true },
        action: "VALIDATE",
      });
    } else if (i === 8) {
      await call("POST", `/companies/${c.id}/domains`, { url: `https://www.facebook.com/demo-${i}-example`, kind: "SOCIAL", evidenceNote: "Démo : page sociale avec même téléphone", signals: { nameMatch: true, phoneMatch: true }, action: "VALIDATE" });
      const v = await get(c.id);
      await call("PATCH", `/companies/${c.id}`, { version: v.version, reason: "Démo : réseaux sociaux seulement", webStatus: "SOCIAL_ONLY", webStatusValidated: true, webConfidence: "MEDIUM" });
    }
  }
  // Courriel générique + base documentée (exemple d'admissibilité courriel).
  await call("POST", `/companies/${picked[4].id}/contacts`, { type: "EMAIL", value: "info@demo-4.example.com", businessVerified: true });
  await call("POST", `/companies/${picked[4].id}/permissions`, { channel: "EMAIL", basis: "IMPLIED_PUBLISHED", evidenceRef: "Démo : adresse publiée sur la page Contact, sans mention de refus", status: "VERIFIED", expiresAt: new Date(Date.now() + 180 * 86_400_000).toISOString() });
  await call("PATCH", "/settings", { key: "sender", value: { businessName: "Relais Web", postalAddress: "Adresse à compléter (démo)", contactEmail: "contact@example.com", contactPhone: null, unsubscribeText: "Répondez « désabonner » pour ne plus recevoir de message." } });

  // 3. Audits sur pages fixtures (aucun réseau) pour les domaines validés.
  const auditIds = picked.slice(4, 8).map((c) => c.id);
  const job = await call("POST", "/jobs", { kind: "AUDIT", companyIds: auditIds, dryRun: false, confirm: true, idempotencyKey: `seed-audit-${Date.now()}` });
  await call("POST", `/jobs/${job.id}/process?limit=10`, {});
  // Recherche simulée (fournisseur mock, réservé à la démo) sur 3 fiches non vérifiées.
  const sj = await call("POST", "/jobs", { kind: "SEARCH", provider: "mock", companyIds: picked.slice(9, 12).map((c) => c.id), dryRun: false, confirm: true, idempotencyKey: `seed-search-${Date.now()}` });
  await call("POST", `/jobs/${sj.id}/process?limit=10`, {});

  // 4. Parcours CRM.
  const path = ["READY", "CONTACTED", "INTERESTED", "DEMO_PLANNED", "DEMO_PRESENTED", "QUOTE_SENT"];
  async function advance(companyId: string, until: string, extra?: Record<string, unknown>) {
    let opp = await call("POST", "/opportunities", { companyId, note: "Démo" });
    for (const s of path) {
      opp = await call("PATCH", `/opportunities/${opp.id}`, { version: opp.version, stage: s });
      if (s === until) break;
    }
    if (extra) opp = await call("PATCH", `/opportunities/${opp.id}`, { version: opp.version, ...extra });
    return opp;
  }
  const day = 86_400_000;
  const o0 = await advance(picked[0].id, "CONTACTED");
  await call("POST", "/activities", { companyId: picked[0].id, opportunityId: o0.id, type: "CALL", result: "NO_ANSWER", note: "Démo : boîte vocale", nextTask: { title: "Rappeler", dueAt: new Date(Date.now() + 2 * 3600_000).toISOString(), channel: "PHONE" } });
  const o1 = await advance(picked[1].id, "DEMO_PLANNED");
  await call("POST", "/tasks", { companyId: picked[1].id, opportunityId: o1.id, title: "Présenter la maquette privée", channel: "MEETING", dueAt: new Date(Date.now() + day).toISOString(), priority: "HIGH" });
  const o2 = await advance(picked[2].id, "QUOTE_SENT");
  await call("POST", "/proposals", { opportunityId: o2.id, offerId: "off_plus", status: "SENT", sentAt: new Date().toISOString(), idempotencyKey: `seed-prop-${Date.now()}` });
  await advance(picked[4].id, "QUOTE_SENT", { stage: "WON", offerId: "off_plus", paymentMode: "VIREMENT", signedAt: new Date(Date.now() - 2 * day).toISOString(), subscriptionStart: new Date(Date.now() - 2 * day).toISOString() });
  await advance(picked[5].id, "CONTACTED", { stage: "LOST", lossReason: "Démo : a déjà un fournisseur" });
  await call("POST", "/activities", { companyId: picked[6].id, type: "CALL", result: "REFUSED", note: "Démo : ne souhaite pas être sollicité" });
  await call("POST", "/tasks", { companyId: picked[7].id, title: "Vérifier le site et l'audit", channel: "INTERNAL", dueAt: new Date(Date.now() - day).toISOString() });
  for (const c of picked) await call("POST", `/companies/${c.id}/recalculate`, {});

  const n = await db.prepare("SELECT COUNT(*) AS n FROM companies WHERE is_demo = 1").first<{ n: number }>();
  console.log(`Seed démo terminé : ${n!.n} entreprises fictives (is_demo = 1). Basculez l'interface sur « Démo » pour les voir.`);
} finally {
  await proxy.dispose();
}
