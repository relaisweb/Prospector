import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Db } from "../../apps/worker/src/db/index.js";
import { reserveBudget } from "../../apps/worker/src/jobs/budget.js";
import { processJob } from "../../apps/worker/src/jobs/engine.js";
import { loadSettings } from "../../apps/worker/src/services/settings.js";
import type { Deps } from "../../apps/worker/src/types.js";
import { key, setup, type TestCtx } from "../helpers/env.js";

const SITE = join(import.meta.dirname, "..", "fixtures", "site");
const page = (f: string) => readFileSync(join(SITE, f), "utf8");
const html = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", ...headers } });

const requested: Request[] = [];
const PUBLIC = ["203.0.113.10".replace("203.0.113", "198.41.200")]; // IP publique fictive
const dns: Record<string, string[]> = {
  "toitures-fixture.ca": PUBLIC,
  "www.toitures-fixture.ca": PUBLIC,
  "spa-fixture.ca": PUBLIC,
  "http-seulement.ca": PUBLIC,
  "rebind-interne.ca": ["10.0.0.7"],
  "redirige-prive.ca": PUBLIC,
  "redirige-nom-prive.ca": PUBLIC,
  "gros-fichier.ca": PUBLIC,
  "lent-429.ca": PUBLIC,
};
const deps: Deps = {
  sleep: async () => {},
  resolveDns: async (h) => dns[h] ?? [],
  auditFetch: async (req) => {
    requested.push(req);
    const u = new URL(req.url);
    if (u.pathname === "/robots.txt") return u.hostname.startsWith("toitures") ? new Response("User-agent: *\nDisallow: /prive\n", { headers: { "Content-Type": "text/plain" } }) : new Response("", { status: 404 });
    switch (u.hostname) {
      case "toitures-fixture.ca":
        if (u.pathname === "/") return html(page("home.html"));
        if (u.pathname === "/contact") return html(page("contact.html"));
        if (u.pathname === "/services") return html(page("services.html"));
        return html("introuvable", 404);
      case "spa-fixture.ca":
        return html(page("spa.html"));
      case "http-seulement.ca":
        if (u.protocol === "https:") throw new TypeError("TLS handshake failed");
        return html(page("home.html"));
      case "redirige-prive.ca":
        return new Response(null, { status: 301, headers: { Location: "http://169.254.169.254/latest/meta-data/" } });
      case "redirige-nom-prive.ca":
        return new Response(null, { status: 302, headers: { Location: "https://rebind-interne.ca/" } });
      case "gros-fichier.ca":
        return html(`<html><body><h1>Gros</h1>${"x".repeat(3 * 1024 * 1024)}</body></html>`);
      case "lent-429.ca":
        return html("trop", 429, { "Retry-After": "120" });
      default:
        throw new TypeError("hôte inconnu");
    }
  },
};

let t: TestCtx;
const one = async (sql: string, ...p: unknown[]) => t.db.prepare(sql).bind(...p).first<any>();
beforeAll(async () => {
  t = await setup({}, deps);
});
afterAll(async () => t.dispose());

async function companyWithSite(name: string, url: string) {
  const id = (await t.call("POST", "/companies", { legalName: name, municipality: "Québec", primaryTrade: "couvreur" })).json.data.id;
  const v = await t.call("POST", `/companies/${id}/domains`, { url, evidenceNote: "RBQ et téléphone identiques", signals: { nameMatch: true, identifierMatch: true, phoneMatch: true }, action: "VALIDATE" });
  expect(v.status, JSON.stringify(v.json)).toBe(201);
  return id as string;
}
async function runJob(kind: "AUDIT" | "SEARCH", companyIds: string[], provider?: string) {
  const est = await t.call("POST", "/jobs", { kind, companyIds, provider, dryRun: true, idempotencyKey: key("job") });
  expect(est.json.data.dryRun).toBe(true);
  const r = await t.call("POST", "/jobs", { kind, companyIds, provider, dryRun: false, confirm: true, idempotencyKey: key("job") });
  if (r.status !== 201) return { create: r, est: est.json.data.estimate };
  const id = r.json.data.id;
  const p = await t.call("POST", `/jobs/${id}/process?limit=10`, {});
  return { id, process: p.json.data, est: est.json.data.estimate, create: r };
}

describe("AC07 — audit d'un site fixture : valeurs exactes, aucun faux Lighthouse", () => {
  it("résultats PASS/FAIL/UNKNOWN attendus", async () => {
    const id = await companyWithSite("Toitures Fixture inc.", "https://toitures-fixture.ca/");
    const job = await runJob("AUDIT", [id]);
    expect(job.est.items).toBe(1);
    expect(job.est.highEstimateMicros).toBe(0);
    expect(job.process.state).toBe("COMPLETED");
    const audits = (await t.call("GET", `/companies/${id}/audits`)).json.data;
    const res = audits[0].result;
    expect(res.method).toBe("http-html-v1");
    expect(res.status).toBe("COMPLETED");
    const got = Object.fromEntries(res.checks.map((c: any) => [c.code, c.result]));
    expect(got).toEqual({
      http_reachable: "PASS",
      https: "PASS",
      viewport: "FAIL",
      title: "PASS",
      meta_description: "FAIL",
      h1: "PASS",
      tel_link: "PASS",
      contact_info: "PASS",
      cta: "PASS",
      form: "PASS",
      services_pages: "PASS",
      services_contact_info: "PASS",
      gallery: "FAIL",
      structured_data: "FAIL",
      lang: "PASS",
      response_time: "NOT_APPLICABLE",
      broken_links: "NOT_APPLICABLE",
    });
    expect(JSON.stringify(res).toLowerCase()).not.toMatch(/lighthouse|core web vitals score|performance_score/);
    expect(res.pages.length).toBeLessThanOrEqual(3);
    // robots.txt respecté : /prive jamais demandé ; aucune entête sensible envoyée.
    expect(requested.some((r) => r.url.includes("/prive"))).toBe(false);
    for (const r of requested) {
      expect(r.headers.get("Cookie")).toBeNull();
      expect(r.headers.get("Authorization")).toBeNull();
      expect(r.headers.get("User-Agent")).toContain("RelaisWebAuditBot");
    }
    // HTML non archivé.
    expect(JSON.stringify(res)).not.toContain("IGNORE ALL PREVIOUS");
    const d = (await t.call("GET", `/companies/${id}`)).json.data;
    expect(d.score.components.need).toBe(8); // seul viewport FAIL compte (formulaire présent)
    expect(d.observations.filter((o: any) => o.method === "http-html-v1").length).toBe(17);
  });

  it("page dynamique : UNKNOWN plutôt qu'absence", async () => {
    const id = await companyWithSite("Spa Fixture inc.", "https://spa-fixture.ca/");
    await runJob("AUDIT", [id]);
    const res = (await t.call("GET", `/companies/${id}/audits`)).json.data[0].result;
    const got = Object.fromEntries(res.checks.map((c: any) => [c.code, c.result]));
    expect(got.viewport).toBe("PASS");
    for (const k of ["h1", "cta", "form", "tel_link", "services_pages", "gallery"]) expect(got[k]).toBe("UNKNOWN");
    const d = (await t.call("GET", `/companies/${id}`)).json.data;
    expect(d.score.components.need).toBe(0);
  });

  it("HTTPS absent confirmé", async () => {
    const id = await companyWithSite("Http Seulement inc.", "https://http-seulement.ca/");
    await runJob("AUDIT", [id]);
    const res = (await t.call("GET", `/companies/${id}/audits`)).json.data[0].result;
    expect(res.checks.find((c: any) => c.code === "https").result).toBe("FAIL");
  });

  it("réponse > 1 Mio tronquée sans plantage", async () => {
    const id = await companyWithSite("Gros Fichier inc.", "https://gros-fichier.ca/");
    const job = await runJob("AUDIT", [id]);
    expect(job.process.state).toBe("COMPLETED");
    expect((await t.call("GET", `/companies/${id}/audits`)).json.data[0].result.pages[0].truncated).toBe(true);
  });

  it("429 : réessayable avec Retry-After, aucune pénalité commerciale", async () => {
    const id = await companyWithSite("Lent 429 inc.", "https://lent-429.ca/");
    const job = await runJob("AUDIT", [id]);
    const j = (await t.call("GET", `/jobs/${job.id}`)).json.data;
    expect(j.items[0].state).toBe("RETRYABLE_ERROR");
    expect(Date.parse(j.items[0].next_attempt_at) - Date.now()).toBeGreaterThan(100_000);
    const c = (await t.call("GET", `/companies/${id}`)).json.data.company;
    expect(c.web_status).toBe("OFFICIAL_SITE_FOUND");
  });
});

describe("AC13 — SSRF et redirections vers cible privée", () => {
  it("saisie d'un domaine privé refusée", async () => {
    const id = (await t.call("POST", "/companies", { legalName: "Ssrf Saisie inc." })).json.data.id;
    for (const url of ["http://127.0.0.1/", "http://localhost/", "http://169.254.169.254/", "http://[::1]/", "http://intranet/", "https://exemple.ca:8443/"]) {
      const r = await t.call("POST", `/companies/${id}/domains`, { url, evidenceNote: "x", signals: { nameMatch: true, phoneMatch: true }, action: "VALIDATE" });
      expect(r.status, url).toBe(422);
    }
  });
  for (const [name, host] of [
    ["Rebind Interne inc.", "rebind-interne.ca"],
    ["Redirige Prive inc.", "redirige-prive.ca"],
    ["Redirige Nom Prive inc.", "redirige-nom-prive.ca"],
  ] as const) {
    it(`bloqué : ${host}`, async () => {
      const before = requested.length;
      const id = await companyWithSite(name, `https://${host}/`);
      const job = await runJob("AUDIT", [id]);
      const j = (await t.call("GET", `/jobs/${job.id}`)).json.data;
      expect(j.items[0].state).toBe("FINAL_ERROR");
      expect(j.items[0].error_code).toBe("SSRF_BLOCKED");
      const res = (await t.call("GET", `/companies/${id}/audits`)).json.data[0];
      expect(res.status).toBe("BLOCKED");
      // Aucune requête n'a atteint une adresse privée.
      for (const r of requested.slice(before)) expect(new URL(r.url).hostname).not.toMatch(/^(169\.254|10\.|127\.)|rebind-interne/);
      expect((await one("SELECT COUNT(*) AS n FROM observations WHERE company_id = ? AND method = 'http-html-v1'", id)).n).toBe(0);
    });
  }
});

describe("AC05 — clé absente, 429, timeout, 403 ne créent jamais NO_SITE_FOUND", () => {
  let b: TestCtx;
  let mode: "429" | "403" | "timeout" | "500" | "empty" | "found" = "429";
  beforeAll(async () => {
    b = await setup({ BRAVE_SEARCH_API_KEY: "cle-factice-test" });
    b.setDeps({
      searchTimeoutMs: 50,
      searchFetch: async (req) => {
        expect(req.headers.get("X-Subscription-Token")).toBe("cle-factice-test");
        if (mode === "429") return new Response("{}", { status: 429, headers: { "Retry-After": "30" } });
        if (mode === "403") return new Response("{}", { status: 403 });
        if (mode === "500") return new Response("{}", { status: 502 });
        if (mode === "timeout") return new Promise((_, rej) => req.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
        if (mode === "empty") return Response.json({ web: { results: [{ url: "https://www.pagesjaunes.ca/x", title: "Annuaire" }] } });
        return Response.json({ web: { results: [{ url: "https://toitures-recherche.ca/", title: "Toitures Recherche inc. Québec" }] } });
      },
    });
  });
  afterAll(async () => b.dispose());
  const status = async (id: string) => (await b.call("GET", `/companies/${id}`)).json.data.company;
  const mk = async (n: string) => (await b.call("POST", "/companies", { legalName: n, municipality: "Québec" })).json.data.id as string;
  const job = async (ids: string[]) => {
    const r = await b.call("POST", "/jobs", { kind: "SEARCH", provider: "brave", companyIds: ids, dryRun: false, confirm: true, idempotencyKey: key("j") });
    if (r.status !== 201) return r;
    await b.call("POST", `/jobs/${r.json.data.id}/process?limit=10`, {});
    return (await b.call("GET", `/jobs/${r.json.data.id}`)).json.data;
  };

  it("sans approbation : fournisseur désactivé, rien n'est appelé", async () => {
    const id = await mk("Sans Approbation inc.");
    const r = await job([id]);
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("PROVIDER_DISABLED");
    expect((await status(id)).web_status).toBe("UNCHECKED");
  });

  it("429, 403, 5xx, timeout : statut web inchangé", async () => {
    await b.call("PATCH", "/settings", { key: "providers", value: { brave: { approved: true, approvalNote: "Test", costPerRequestMicros: 7000, storageRightsValidated: true }, mockSearch: { enabled: false }, httpAudit: { enabled: true }, ai: { enabled: false, provider: "disabled", model: null } } });
    for (const m of ["429", "403", "500", "timeout"] as const) {
      mode = m;
      const id = await mk(`Echec ${m} inc.`);
      const j = await job([id]);
      expect(["RETRYABLE_ERROR", "FINAL_ERROR"]).toContain(j.items[0].state);
      const c = await status(id);
      expect(c.web_status, m).toBe("UNCHECKED");
      expect(c.web_status).not.toBe("NO_SITE_FOUND");
      if (m === "429") expect(j.state).toBe("PAUSED");
      if (m === "403") expect(j.items[0].error_code).toBe("FORBIDDEN");
    }
    // Clé absente (environnement sans clé) : désactivé.
    const nokey = await setup();
    const id = (await nokey.call("POST", "/companies", { legalName: "Sans Cle inc." })).json.data.id;
    const r = await nokey.call("POST", "/jobs", { kind: "SEARCH", provider: "brave", companyIds: [id], dryRun: false, confirm: true, idempotencyKey: key("j") });
    expect(r.json.error.code).toBe("PROVIDER_DISABLED");
    await nokey.dispose();
  });

  it("recherches réussies sans résultat : NO_SITE_FOUND non validé, confiance faible, 0 point", async () => {
    mode = "empty";
    const id = await mk("Vraiment Introuvable inc.");
    const j = await job([id]);
    expect(j.items[0].state).toBe("SUCCESS");
    const c = await status(id);
    expect(c.web_status).toBe("NO_SITE_FOUND");
    expect(c.web_status_validated).toBe(0);
    expect(c.web_confidence).toBe("LOW");
    const d = (await b.call("GET", `/companies/${id}`)).json.data;
    expect(d.score.components.need).toBe(0);
    expect(d.score.provisional).toBe(true);
    // Résultats bruts non conservés.
    expect(JSON.stringify(d.observations)).not.toContain("pagesjaunes");
  });

  it("résultat trouvé : candidat à revoir (jamais validé automatiquement), coût enregistré", async () => {
    mode = "found";
    const id = await mk("Toitures Recherche inc.");
    const j = await job([id]);
    expect(j.items[0].state).toBe("SUCCESS");
    const d = (await b.call("GET", `/companies/${id}`)).json.data;
    expect(d.company.web_status).toBe("AMBIGUOUS");
    expect(d.domains[0].status).toBe("TO_REVIEW");
    expect(j.usage.find((u: any) => u.state === "COMMITTED").micros).toBe(14000);
  });
});

describe("AC14 — plafonds en concurrence, annulation, reprise, sans duplication", () => {
  it("plafond mensuel respecté sous 20 réservations concurrentes", async () => {
    const db = new Db(t.db);
    const s = await loadSettings(db, t.env);
    s.budget = { ...s.budget, monthlyCad: 0.5, jobCad: 100, searchesPerDay: 1000, concurrencyPerProvider: 50 };
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => reserveBudget(db, s, { provider: "test-paid", jobId: null, jobItemId: null, requestKey: key(`r${i}`), units: 1, costMicros: 100_000 })));
    expect(res.filter((r) => r.ok)).toHaveLength(5);
    expect(res.filter((r) => !r.ok).every((r) => r.reason === "MONTHLY_CAP")).toBe(true);
    const total = await one("SELECT SUM(reserved_cost_micros) AS s FROM api_usage WHERE provider = 'test-paid'");
    expect(total.s).toBe(500_000);
  });
  it("simultanéité par adaptateur et quota journalier", async () => {
    const db = new Db(t.db);
    const s = await loadSettings(db, t.env);
    s.budget = { ...s.budget, monthlyCad: 1000, jobCad: 1000, searchesPerDay: 1000, concurrencyPerProvider: 2 };
    const res = await Promise.all(Array.from({ length: 10 }, () => reserveBudget(db, s, { provider: "test-conc", jobId: null, jobItemId: null, requestKey: key("c"), units: 1, costMicros: 0 })));
    expect(res.filter((r) => r.ok)).toHaveLength(2);
    s.budget.concurrencyPerProvider = 100;
    s.budget.searchesPerDay = 3;
    const d = await Promise.all(Array.from({ length: 6 }, () => reserveBudget(db, s, { provider: "test-day", jobId: null, jobItemId: null, requestKey: key("d"), units: 1, costMicros: 0 })));
    expect(d.filter((r) => r.ok)).toHaveLength(3);
  });

  async function demoCompanies(n: number, prefix: string) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `cmp_${prefix}_${i}`;
      await t.db
        .prepare("INSERT INTO companies (id, legal_name, search_name, name_key, municipality, origin, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, 'Québec', 'DEMO', 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')")
        .bind(id, `${prefix} Démo ${i}`, `${prefix.toLowerCase()} demo ${i}`, `${prefix.toLowerCase()} demo ${i}`)
        .run();
      ids.push(id);
    }
    return ids;
  }

  it("traitement concurrent dupliqué : chaque effet une seule fois", async () => {
    const ids = await demoCompanies(4, "Dup");
    const r = await t.call("POST", "/jobs", { kind: "SEARCH", provider: "mock", companyIds: ids, dryRun: false, confirm: true, idempotencyKey: "dup-job-key-1" });
    expect(r.status).toBe(201);
    // Même clé d'idempotence : pas de second job.
    expect((await t.call("POST", "/jobs", { kind: "SEARCH", provider: "mock", companyIds: ids, dryRun: false, confirm: true, idempotencyKey: "dup-job-key-1" })).json.data.idempotent).toBe(true);
    const id = r.json.data.id;
    const db = new Db(t.db);
    await Promise.all([processJob(db, t.env, deps, id, 10), processJob(db, t.env, deps, id, 10), processJob(db, t.env, deps, id, 10)]);
    const j = (await t.call("GET", `/jobs/${id}`)).json.data;
    expect(j.state).toBe("COMPLETED");
    expect(j.items.every((i: any) => i.state === "SUCCESS" && i.attempts === 1)).toBe(true);
    expect((await one("SELECT COUNT(*) AS n FROM api_usage WHERE job_id = ?", id)).n).toBe(8);
    expect((await one(`SELECT COUNT(*) AS n FROM domains WHERE company_id IN (${ids.map(() => "?").join(",")})`, ...ids)).n).toBe(8);
    expect((await one(`SELECT MAX(searches_done) AS m FROM companies WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)).m).toBe(2);
  });

  it("annulation : arrête les nouveaux éléments", async () => {
    const ids = await demoCompanies(4, "Annul");
    const id = (await t.call("POST", "/jobs", { kind: "SEARCH", provider: "mock", companyIds: ids, dryRun: false, confirm: true, idempotencyKey: key("j") })).json.data.id;
    await t.call("POST", `/jobs/${id}/process?limit=1`, {});
    const c = await t.call("POST", `/jobs/${id}/cancel`, {});
    expect(c.json.data.cancelledItems).toBe(3);
    expect((await t.call("POST", `/jobs/${id}/process?limit=10`, {})).json.data.processed).toBe(0);
    const j = (await t.call("GET", `/jobs/${id}`)).json.data;
    expect(j.state).toBe("CANCELLED");
    expect(j.items.filter((i: any) => i.state === "SUCCESS")).toHaveLength(1);
  });

  it("quota fournisseur : pause, reprise et relance des seules erreurs réessayables", async () => {
    const [okId] = await demoCompanies(1, "Normal");
    await t.db.prepare("INSERT INTO companies (id, legal_name, search_name, name_key, origin, is_demo, created_at, updated_at) VALUES ('cmp_quota', 'Quota Démo', 'quota demo', 'quota demo', 'DEMO', 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run();
    const id = (await t.call("POST", "/jobs", { kind: "SEARCH", provider: "mock", companyIds: ["cmp_quota", okId], dryRun: false, confirm: true, idempotencyKey: key("j") })).json.data.id;
    await t.call("POST", `/jobs/${id}/process?limit=10`, {});
    let j = (await t.call("GET", `/jobs/${id}`)).json.data;
    expect(j.state).toBe("PAUSED");
    expect(j.pause_reason).toBe("PROVIDER_RATE_LIMITED");
    expect((await t.call("POST", `/jobs/${id}/process`, {})).json.error.code).toBe("JOB_PAUSED");
    expect((await t.call("POST", `/jobs/${id}/resume`, {})).status).toBe(200);
    const rr = await t.call("POST", `/jobs/${id}/retry`, {});
    expect(rr.json.data.requeued).toBe(1);
    j = (await t.call("GET", `/jobs/${id}`)).json.data;
    expect(j.items.find((i: any) => i.company_id === "cmp_quota").state).toBe("PENDING");
    const c = (await t.call("GET", "/companies/cmp_quota")).json.data.company;
    expect(c.web_status).not.toBe("NO_SITE_FOUND");
  });

  it("bail expiré avec appel incertain : aucun nouvel appel, revue manuelle", async () => {
    const [cid] = await demoCompanies(1, "Incertain");
    const id = (await t.call("POST", "/jobs", { kind: "SEARCH", provider: "mock", companyIds: [cid], dryRun: false, confirm: true, idempotencyKey: key("j") })).json.data.id;
    const item = await one("SELECT id FROM job_items WHERE job_id = ?", id);
    await t.db.prepare("UPDATE job_items SET state = 'RUNNING', attempts = 1, lease_until = '2000-01-01T00:00:00Z' WHERE id = ?").bind(item.id).run();
    await t.db.prepare("INSERT INTO api_usage (id, provider, job_id, job_item_id, request_key, units, reserved_cost_micros, state, day, month, occurred_at) VALUES ('use_x', 'mock', ?, ?, 'inflight-x', 1, 0, 'RESERVED', '2026-12-05', '2026-12', '2026-12-05T00:00:00Z')").bind(id, item.id).run();
    await t.call("POST", `/jobs/${id}/process`, {});
    const j = (await t.call("GET", `/jobs/${id}`)).json.data;
    expect(j.items[0].error_code).toBe("UNCERTAIN_NEEDS_REVIEW");
    expect((await one("SELECT COUNT(*) AS n FROM api_usage WHERE job_id = ?", id)).n).toBe(1);
  });
});

describe("AC15 — export sans contenu restreint ni injection", () => {
  it("formules neutralisées, champs de source non approuvée masqués, aucune coordonnée", async () => {
    const id = (await t.call("POST", "/companies", { legalName: "=HYPERLINK(\"http://x\")", municipality: "@Québec" })).json.data.id;
    await t.call("POST", `/companies/${id}/contacts`, { type: "PHONE", value: "4185550111", businessVerified: true });
    await t.db
      .prepare("INSERT INTO companies (id, legal_name, search_name, name_key, municipality, origin, is_demo, created_at, updated_at) VALUES ('cmp_rbq_x', 'Source Non Approuvée inc.', 'x', 'x', 'Québec', 'IMPORT', 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')")
      .run();
    const r = await t.call("GET", "/exports/companies?scope=real");
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toContain("text/csv");
    expect(r.text).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(r.text).toContain("'@Québec");
    expect(r.text).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(r.text).not.toContain("4185550111");
    expect(r.text).not.toContain("+1418");
    const line = r.text.split("\r\n").find((l) => l.startsWith("cmp_rbq_x"))!;
    expect(line).toContain("[restreint]");
    expect(line).not.toContain("Source Non Approuvée");
  });
});
