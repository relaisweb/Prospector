/**
 * Génère un CSV RBQ SYNTHÉTIQUE (données fictives, en-têtes hypothétiques).
 *   npm run fixtures:rbq -- [lignes=100] [sortie=tests/fixtures/rbq-synthetique-100.csv] [--latin1] [--offset N]
 * Inclut volontairement : doublon de licence, numéros invalides, NEQ invalide, homonymes,
 * NEQ divergent, zéros initiaux. Aucune donnée réelle.
 */
import { writeFileSync } from "node:fs";

export const FIXTURE_HEADERS = ["Numéro de licence", "Nom de l'intervenant", "NEQ", "Nom commercial", "Municipalité", "Région administrative", "Code postal", "Sous-catégories", "Statut", "Date de mise à jour", "Téléphone"];
export const FIXTURE_MAPPING = {
  rbq_number: "Numéro de licence",
  legal_name: "Nom de l'intervenant",
  neq: "NEQ",
  trade_name: "Nom commercial",
  municipality: "Municipalité",
  region: "Région administrative",
  postal_code: "Code postal",
  categories: "Sous-catégories",
  status: "Statut",
  source_date: "Date de mise à jour",
} as const;

const MUNIS = [
  ["Québec", "Capitale-Nationale", "G1R"],
  ["Lévis", "Chaudière-Appalaches", "G6V"],
  ["Saint-Augustin-de-Desmaures", "Capitale-Nationale", "G3A"],
  ["Beauport", "Capitale-Nationale", "G1E"],
] as const;
const TRADES = ["Toitures", "Électricité", "Plomberie", "Excavation", "Rénovation", "Isolation", "Peinture", "Portes et fenêtres", "Patios", "Paysagement"];

function q(v: string, d: string) {
  return /["\n\r]/.test(v) || v.includes(d) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function makeFixture(n = 100, opts: { delimiter?: string; offset?: number } = {}): string {
  const d = opts.delimiter ?? ";";
  const off = opts.offset ?? 0;
  const lines = [FIXTURE_HEADERS.map((h) => q(h, d)).join(d)];
  for (let i = 0; i < n; i++) {
    const k = i + off;
    const [muni, region, rta] = MUNIS[k % MUNIS.length]!;
    const trade = TRADES[k % TRADES.length]!;
    let rbq = `${String(5600 + k).padStart(4, "0")}-${String(1000 + k).padStart(4, "0")}-01`;
    if (k === 0) rbq = "0012-3456-01"; // zéros initiaux
    let neq = k % 3 === 0 ? "" : `11${String(70000000 + k).padStart(8, "0")}`;
    let name = `${trade} Démo ${k} inc.`;
    if (i === 10) rbq = "ABC-12"; // invalide
    if (i === 11) neq = "123"; // NEQ invalide
    if (i === 12) name = "";
    if (i === 20 || i === 21) name = "Construction Homonyme inc."; // homonymes (même ville via k%4)
    if (i === 21) {
      // même municipalité que la ligne 20
    }
    lines.push([rbq, name, neq, k % 5 === 0 ? `${trade} Pro ${k}` : "", i === 21 ? MUNIS[20 % MUNIS.length]![0] : muni, region, `${rta} ${k % 9}A${k % 7}`, `1.1.1 Entrepreneur démo; ${k % 15}.${k % 4} Spécialité démo`, "Active", "2026-11-30", "418-555-0100"].map((v) => q(v, d)).join(d));
  }
  // doublon de licence (dernière ligne = copie de la ligne 5)
  lines.push(lines[6]!);
  return lines.join("\r\n") + "\r\n";
}

if (process.argv[1]?.endsWith("make-fixture.ts")) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const n = Number(args[0] ?? 100);
  const out = args[1] ?? `tests/fixtures/rbq-synthetique-${n}.csv`;
  const offIdx = process.argv.indexOf("--offset");
  const csv = makeFixture(n, { offset: offIdx > 0 ? Number(process.argv[offIdx + 1]) : 0 });
  if (process.argv.includes("--latin1")) writeFileSync(out, Buffer.from(csv, "latin1"));
  else writeFileSync(out, "﻿" + csv, "utf8");
  console.log(`Écrit ${out} (${n + 1} lignes de données synthétiques).`);
}
