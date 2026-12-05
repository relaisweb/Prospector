import { describe, expect, it } from "vitest";
import { computeMatch, computePriority, DEFAULT_WEIGHTS, priorityLetter } from "@rwp/shared";

describe("score de priorité (§4.2)", () => {
  it("AC08 : exemple du cahier = 87", () => {
    const r = computePriority({
      webStatus: "NO_SITE_FOUND",
      webStatusValidated: true,
      tradeTargeted: true,
      zoneTargeted: true,
      licenseActive: true,
      recentProjectConfirmed: true,
      phoneConfirmed: true,
    });
    expect(r.score).toBe(87);
    expect(r.components).toEqual({ need: 50, fit: 20, activity: 10, reach: 7 });
    expect(r.priority).toBe("A");
    expect(r.provisional).toBe(false);
    expect(r.version).toBe(1);
  });

  it("est déterministe", () => {
    const input = { webStatus: "SOCIAL_ONLY" as const, webStatusValidated: true, tradeTargeted: true };
    expect(computePriority(input)).toEqual(computePriority(input));
  });

  it("les inconnus valent 0 sans pénalité et rendent le score provisoire", () => {
    const r = computePriority({ webStatus: "UNCHECKED", webStatusValidated: false });
    expect(r.score).toBe(0);
    expect(r.provisional).toBe(true);
    expect(r.lines.every((l) => l.points >= 0)).toBe(true);
    expect(r.evidenceCoverage).toBe(0);
  });

  it("NO_SITE_FOUND non validé ne donne aucun point", () => {
    const r = computePriority({ webStatus: "NO_SITE_FOUND", webStatusValidated: false, tradeTargeted: true });
    expect(r.components.need).toBe(0);
    expect(r.provisional).toBe(true);
  });

  it("erreur / inaccessible / ambigu : 0 provisoire", () => {
    for (const ws of ["ERROR", "SITE_UNREACHABLE", "AMBIGUOUS"] as const) {
      const r = computePriority({ webStatus: ws, webStatusValidated: true });
      expect(r.components.need).toBe(0);
      expect(r.provisional).toBe(true);
    }
  });

  it("audit : seuls les FAIL constatés comptent, UNKNOWN = 0", () => {
    const r = computePriority({
      webStatus: "OFFICIAL_SITE_FOUND",
      webStatusValidated: true,
      audit: { https: "FAIL", viewport: "UNKNOWN", cta: "FAIL", form: "PASS", servicesContactInfo: "FAIL" },
      majorDefectConfirmed: true,
    });
    expect(r.components.need).toBe(10 + 10 + 7 + 5);
  });

  it("borné à 0–100 et aux maximums de composantes", () => {
    const w = { ...DEFAULT_WEIGHTS, reach: { phoneConfirmed: 10, extraChannelConfirmed: 10, max: 10 } };
    const r = computePriority({ webStatus: "NO_SITE_FOUND", webStatusValidated: true, tradeTargeted: true, zoneTargeted: true, residentialConfirmed: true, licenseActive: true, recentProjectConfirmed: true, recentActivityConfirmed: true, phoneConfirmed: true, extraChannelConfirmed: true }, w);
    expect(r.components.reach).toBe(10);
    expect(r.score).toBe(100);
  });

  it("lettres de priorité", () => {
    expect([100, 80, 79, 60, 59, 40, 39, 0].map(priorityLetter)).toEqual(["A", "A", "B", "B", "C", "C", "D", "D"]);
  });
});

describe("correspondance entreprise/site (§3.3)", () => {
  it("jamais acceptée sur le seul nom", () => {
    expect(computeMatch({ nameMatch: true }).decision).toBe("REJECT");
  });
  it("candidat fort : ≥ 80, 2 signaux, aucun conflit", () => {
    const m = computeMatch({ nameMatch: true, identifierMatch: true, locationMatch: true });
    expect(m.score).toBe(95);
    expect(m.decision).toBe("STRONG_CANDIDATE");
  });
  it("identifiant contradictoire : forte pénalité et revue", () => {
    const m = computeMatch({ nameMatch: true, locationMatch: true, phoneMatch: true, identifierMatch: false });
    expect(m.score).toBe(25);
    expect(m.conflicts).toContain("IDENTIFIER_CONTRADICTION");
    expect(m.decision).toBe("REJECT");
  });
  it("conflit critique : revue même avec score élevé", () => {
    expect(computeMatch({ nameMatch: true, identifierMatch: true, phoneMatch: true, criticalConflict: true }).decision).toBe("HUMAN_REVIEW");
  });
  it("homonyme (nom + ville seulement) : revue humaine", () => {
    expect(computeMatch({ nameMatch: true, locationMatch: true }).decision).toBe("HUMAN_REVIEW");
  });
  it("plafonné à 100", () => {
    expect(computeMatch({ nameMatch: true, locationMatch: true, identifierMatch: true, phoneMatch: true, tradeMatch: true }).score).toBe(100);
  });
});
