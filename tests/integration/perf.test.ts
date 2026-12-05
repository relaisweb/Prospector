/**
 * Volume : 10 000 entreprises SYNTHÉTIQUES (is_demo) dans un D1 local (workerd), mesures API.
 *   npm run perf
 * Cible pilote (§15) : interactions usuelles < 1 s côté API en local. Mesures écrites dans
 * test-results/perf.json ; elles ne préjugent pas de la latence en production (réseau, D1 distant).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup, type TestCtx } from "../helpers/env.js";

const N = 10_000;
const MUNIS = ["Québec", "Lévis", "Beauport", "Saint-Augustin-de-Desmaures", "Sainte-Foy", "Charlesbourg"];
const TRADES = ["couvreur", "electricien", "plombier", "renovation", null];
const WEB = ["UNCHECKED", "UNCHECKED", "NO_SITE_FOUND", "OFFICIAL_SITE_FOUND", "AMBIGUOUS"];
let t: TestCtx;
const results: { name: string; runs: number; medianMs: number; maxMs: number; rows?: number }[] = [];

beforeAll(async () => {
  t = await setup();
  const ts = "2026-12-01T00:00:00.000Z";
  for (let start = 0; start < N; start += 500) {
    const stmts: D1PreparedStatement[] = [];
    for (let i = start; i < Math.min(N, start + 500); i++) {
      const name = `Entreprise Synthétique ${String(i).padStart(5, "0")} inc.`;
      const key = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
      const score = (i * 37) % 101;
      stmts.push(
        t.db
          .prepare(
            `INSERT INTO companies (id, legal_name, search_name, name_key, municipality, municipality_search, region, primary_trade, origin, is_demo, web_status,
               score_current, score_provisional, priority, created_at, updated_at, verified_at)
             VALUES (?, ?, ?, ?, ?, ?, 'Capitale-Nationale', ?, 'DEMO', 1, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            `cmp_perf_${String(i).padStart(5, "0")}`,
            name,
            key,
            key,
            MUNIS[i % MUNIS.length],
            MUNIS[i % MUNIS.length]!.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""),
            TRADES[i % TRADES.length],
            WEB[i % WEB.length],
            score,
            i % 3 === 0 ? 1 : 0,
            score >= 80 ? "A" : score >= 60 ? "B" : score >= 40 ? "C" : "D",
            ts,
            ts,
            i % 4 === 0 ? ts : null,
          ),
      );
      stmts.push(
        t.db
          .prepare("INSERT INTO licenses (id, company_id, rbq_number, rbq_number_source, source_status, created_at, updated_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)")
          .bind(`lic_perf_${i}`, `cmp_perf_${String(i).padStart(5, "0")}`, `56${String(i).padStart(8, "0")}`, `56${String(i).padStart(8, "0")}`, ts, ts),
      );
      stmts.push(
        t.db
          .prepare("INSERT INTO external_ids (id, company_id, kind, value_normalized, value_source, source_id, created_at) VALUES (?, ?, 'RBQ', ?, ?, 'src_demo', ?)")
          .bind(`ext_perf_${i}`, `cmp_perf_${String(i).padStart(5, "0")}`, `56${String(i).padStart(8, "0")}`, `56${String(i).padStart(8, "0")}`, ts),
      );
      // Un tiers des fiches vérifiées ont un téléphone professionnel (file du jour réaliste).
      if (i % 12 === 0)
        stmts.push(
          t.db
            .prepare("INSERT INTO contacts (id, company_id, type, value_normalized, business_verified, status, created_at, updated_at) VALUES (?, ?, 'PHONE', ?, 1, 'ACTIVE', ?, ?)")
            .bind(`ctc_perf_${i}`, `cmp_perf_${String(i).padStart(5, "0")}`, `+1418555${String(i % 10000).padStart(4, "0")}`, ts, ts),
        );
    }
    await t.db.batch(stmts);
  }
}, 300_000);

afterAll(async () => {
  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/perf.json", JSON.stringify({ companies: N, environment: "workerd local (getPlatformProxy), D1 SQLite local", node: process.version, measuredAt: new Date().toISOString(), results }, null, 2));
  console.table(results);
  await t?.dispose();
});

async function measure(name: string, path: string, runs = 5) {
  const times: number[] = [];
  let rows: number | undefined;
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    const r = await t.call("GET", path);
    times.push(performance.now() - s);
    expect(r.status, `${path} ${r.text.slice(0, 200)}`).toBe(200);
    rows = Array.isArray(r.json?.data) ? r.json.data.length : undefined;
  }
  times.sort((a, b) => a - b);
  const res = { name, runs, medianMs: Math.round(times[Math.floor(runs / 2)]!), maxMs: Math.round(times[runs - 1]!), rows };
  results.push(res);
  return res;
}

describe(`volume : ${N} entreprises synthétiques`, () => {
  it("liste paginée (50) triée par score, filtres, recherche, pages suivantes, tableau de bord", async () => {
    const cases: [string, string][] = [
      ["liste score (50)", "/companies?scope=demo&limit=50"],
      ["liste nom (50)", "/companies?scope=demo&sort=name&limit=50"],
      ["filtre municipalité+métier", "/companies?scope=demo&municipality=Lévis&trade=plombier&limit=50"],
      ["filtre statut web+priorité", "/companies?scope=demo&webStatus=NO_SITE_FOUND&priority=A&limit=50"],
      ["recherche nom", "/companies?scope=demo&q=Synth%C3%A9tique%2009&limit=50"],
      ["recherche licence", "/companies?scope=demo&q=5600009999&limit=50"],
      ["tableau de bord démo", "/dashboard?scope=demo"],
      ["rapports démo", "/reports?scope=demo"],
      ["file du jour démo", "/daily?scope=demo"],
      ["prospects page 1 (50, défaut)", "/companies?limit=50"],
    ];
    for (const [n, p] of cases) {
      const r = await measure(n, p);
      expect(r.medianMs, `${n} médiane ${r.medianMs} ms`).toBeLessThan(1000);
    }
    // Pagination profonde par curseur : stable (pas d'OFFSET).
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 5; page++) {
      const r = await t.call("GET", `/companies?scope=demo&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const c of r.json.data) seen.add(c.id);
      cursor = r.json.meta.nextCursor;
    }
    expect(seen.size).toBe(250);
  }, 300_000);
});
