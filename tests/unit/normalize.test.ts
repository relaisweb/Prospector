import { describe, expect, it } from "vitest";
import {
  companyNameKey,
  detectDelimiter,
  detectEncoding,
  escapeLike,
  formatCents,
  normalizeEmail,
  normalizeHeader,
  normalizeNeq,
  normalizePhone,
  normalizeRbq,
  normalizeRow,
  normalizeText,
  parseCategories,
  parseDollarsToCents,
  postalPrefix,
  sanitizeCsvCell,
  searchKey,
  suggestMapping,
  toCsv,
  validateMapping,
  computeMrr,
  rate,
  median,
  torontoDay,
  torontoDayStartUtc,
  shiftDay,
} from "@rwp/shared";

describe("normalisation", () => {
  it("NFC, espaces, accents pour recherche seulement", () => {
    expect(normalizeText("  Toitures  Côté   inc. ")).toBe("Toitures Côté inc.");
    expect(normalizeText("Coté")).toBe("Coté");
    expect(searchKey("Toitures CÔTÉ & Fils Inc.")).toBe("toitures cote fils inc");
    expect(companyNameKey("Toitures Côté Inc.")).toBe(companyNameKey("TOITURES COTE LTÉE"));
  });
  it("préserve les zéros initiaux des identifiants", () => {
    expect(normalizeRbq("0012-3456-01")).toBe("0012345601");
    expect(normalizeNeq("0012345678")).toBe("0012345678");
    expect(normalizeNeq("123")).toBeNull();
    expect(normalizeRbq("ABC")).toBeNull();
    expect(postalPrefix("g1r 4p5")).toBe("G1R");
    expect(postalPrefix("G1R")).toBe("G1R");
    expect(postalPrefix("12345")).toBeNull();
  });
  it("téléphone et courriel", () => {
    expect(normalizePhone("(418) 555-0101 poste 22")).toBe("+14185550101");
    expect(normalizePhone("1-418-555-0101")).toBe("+14185550101");
    expect(normalizePhone("555-0101")).toBeNull();
    expect(normalizeEmail(" Info@Exemple.CA ")).toBe("info@exemple.ca");
    expect(normalizeEmail("pas un courriel")).toBeNull();
  });
  it("échappe LIKE", () => {
    expect(escapeLike("50%_a\\b")).toBe("50\\%\\_a\\\\b");
  });
});

describe("CSV RBQ : en-têtes, encodages, mapping", () => {
  it("variantes d'en-têtes (BOM, accents, casse)", () => {
    expect(normalizeHeader("﻿Numéro de licence")).toBe("numero de licence");
    const s = suggestMapping(["﻿NUMÉRO DE LICENCE", "Nom de l'intervenant", "Municipalité", "Téléphone", "NEQ"]);
    expect(s.mapping.rbq_number).toBe("﻿NUMÉRO DE LICENCE");
    expect(s.mapping.legal_name).toBe("Nom de l'intervenant");
    expect(s.mapping.neq).toBe("NEQ");
    expect(s.excludedHeaders).toContain("Téléphone");
  });
  it("refuse un schéma inconnu sans mapping", () => {
    expect(validateMapping(["a", "b"], {}).ok).toBe(false);
    expect(validateMapping(["Lic", "Nom"], { rbq_number: "Lic", legal_name: "Nom" }).ok).toBe(true);
    expect(validateMapping(["Lic", "Nom", "Téléphone"], { rbq_number: "Lic", legal_name: "Nom", trade_name: "Téléphone" }).ok).toBe(false);
  });
  it("séparateur et encodage", () => {
    expect(detectDelimiter('a;b;"c;d"')).toBe(";");
    expect(detectDelimiter("a,b,c")).toBe(",");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(detectEncoding(new TextEncoder().encode("Québec"))).toBe("utf-8");
    expect(detectEncoding(new Uint8Array([0x51, 0x75, 0xe9, 0x62, 0x65, 0x63]))).toBe("windows-1252");
    expect(detectEncoding(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe("utf-8");
  });
  it("normalise une ligne et rapporte les erreurs expurgées", () => {
    const map = { rbq_number: "Lic", legal_name: "Nom", neq: "NEQ", postal_code: "CP", categories: "Cat" };
    const ok = normalizeRow({ Lic: "0012-3456-01", Nom: " Toitures  Démo ", NEQ: "", CP: "G1R 4P5", Cat: "1.1.1 Bâtiments résidentiels; 7 Toitures" }, map, 2);
    expect(ok.ok && ok.record.rbqNumber).toBe("0012345601");
    expect(ok.ok && ok.record.postalPrefix).toBe("G1R");
    expect(ok.ok && ok.record.categories).toEqual([{ code: "1.1.1", label: "Bâtiments résidentiels" }, { code: "7", label: "Toitures" }]);
    const bad = normalizeRow({ Lic: "12", Nom: "X" }, map, 3);
    expect(!bad.ok && bad.code).toBe("RBQ_INVALID");
    expect(!bad.ok && bad.detail).not.toContain("12)");
    const badNeq = normalizeRow({ Lic: "12345678", Nom: "X", NEQ: "99" }, map, 4);
    expect(!badNeq.ok && badNeq.code).toBe("NEQ_INVALID");
  });
  it("catégories sans supposition", () => {
    expect(parseCategories("")).toEqual([]);
    expect(parseCategories("texte libre")).toEqual([]);
  });
});

describe("export CSV : injection de formule (AC15)", () => {
  it("neutralise =, +, -, @, tabulation, retour chariot", () => {
    for (const v of ["=1+1", "+cmd", "-2", "@SUM(A1)", "\tx", "\rx"]) expect(sanitizeCsvCell(v).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(toCsv(["a"], [["=HYPERLINK()"]])).toContain("'=HYPERLINK()");
  });
});

describe("montants et KPI", () => {
  it("format cents", () => {
    expect(formatCents(150000).replace(/\s/g, " ")).toMatch(/1 500,00 \$/);
    expect(parseDollarsToCents("1 500,50")).toBe(150050);
    expect(parseDollarsToCents("12.5")).toBe(1250);
    expect(parseDollarsToCents("abc")).toBeNull();
  });
  it("MRR à une date (abonnements actifs, hors taxes)", () => {
    const rows = [
      { monthlyCents: 12900, subscriptionStart: "2026-01-01T00:00:00.000Z", subscriptionEnd: null },
      { monthlyCents: 29900, subscriptionStart: "2026-06-01T00:00:00.000Z", subscriptionEnd: "2026-09-01T00:00:00.000Z" },
      { monthlyCents: 49900, subscriptionStart: "2027-01-01T00:00:00.000Z", subscriptionEnd: null },
      { monthlyCents: null, subscriptionStart: "2026-01-01T00:00:00.000Z", subscriptionEnd: null },
    ];
    expect(computeMrr(rows, "2026-07-01T00:00:00.000Z")).toBe(42800);
    expect(computeMrr(rows, "2026-12-01T00:00:00.000Z")).toBe(12900);
  });
  it("dénominateur nul = N/A, médiane", () => {
    expect(rate(1, 0)).toBeNull();
    expect(rate(1, 4)).toBe(0.25);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([])).toBeNull();
  });
  it("jours civils à Toronto (heure d'été / normale)", () => {
    expect(torontoDay("2026-12-05T03:00:00.000Z")).toBe("2026-12-04");
    expect(torontoDayStartUtc("2026-12-05")).toBe("2026-12-05T05:00:00.000Z");
    expect(torontoDayStartUtc("2026-07-01")).toBe("2026-07-01T04:00:00.000Z");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  });
});
