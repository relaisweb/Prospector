import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup, key, type TestCtx } from "../helpers/env.js";

let t: TestCtx;
beforeAll(async () => {
  t = await setup();
});
afterAll(async () => t.dispose());

const SENDER = { businessName: "Relais Web (test)", postalAddress: "123 rue Fictive, Québec QC G1R 0A0", contactEmail: "info@relaisweb.example", contactPhone: null, unsubscribeText: "Pour ne plus recevoir de messages, répondez « ARRÊT »." };

async function newCompany(name: string, extra: Record<string, unknown> = {}) {
  const r = await t.call("POST", "/companies", { legalName: name, municipality: "Québec", region: "Capitale-Nationale", primaryTrade: "couvreur", ...extra });
  expect(r.status).toBe(201);
  return r.json.data.id as string;
}
async function company(id: string) {
  return (await t.call("GET", `/companies/${id}`)).json.data;
}
async function prepareProspect(id: string) {
  expect((await t.call("POST", `/companies/${id}/contacts`, { type: "PHONE", value: "418 555-0199", businessVerified: true, label: "Bureau" })).status).toBe(201);
  expect((await t.call("POST", `/companies/${id}/observations`, { type: "SEARCH_PERFORMED", value: "Recherche manuelle : 2 requêtes, aucun site", confidence: "MEDIUM", verified: true })).status).toBe(201);
  expect((await t.call("POST", `/companies/${id}/observations`, { type: "RECENT_PROJECT", value: "Chantier 2026 publié par l'entreprise", evidenceUrl: "https://exemple-preuve.ca/chantier", confidence: "HIGH", verified: true })).status).toBe(201);
  const c = (await company(id)).company;
  const p = await t.call("PATCH", `/companies/${id}`, { version: c.version, reason: "Revue manuelle", webStatus: "NO_SITE_FOUND", webStatusValidated: true, webConfidence: "MEDIUM", webConfidenceReason: "2 recherches sans résultat", verified: true });
  expect(p.status).toBe(200);
  return p.json.data.score;
}

describe("AC08 — score 87 dans l'application", () => {
  it("cas du cahier reproduit de bout en bout", async () => {
    const id = await newCompany("Toitures Exemple Quatre-Vingt-Sept inc.", { rbqNumber: "8700-0000-01" });
    // licence saisie manuellement : « MANUAL », donc on la marque active via un import n'est pas requis ici :
    await t.db.prepare("UPDATE licenses SET source_status = 'ACTIVE' WHERE company_id = ?").bind(id).run();
    const score = await prepareProspect(id);
    expect(score.score).toBe(87);
    expect(score.provisional).toBe(false);
    expect(score.priority).toBe("A");
    const d = await company(id);
    expect(d.score.lines.length).toBeGreaterThan(5);
  });
});

describe("AC06 — validation manuelle d'un domaine, preuve et date", () => {
  it("refuse le nom seul, accepte deux signaux, refuse un annuaire", async () => {
    const id = await newCompany("Électricité Domaine inc.");
    const only = await t.call("POST", `/companies/${id}/domains`, { url: "electricite-domaine.ca", evidenceNote: "Nom", signals: { nameMatch: true }, action: "VALIDATE" });
    expect(only.json.error.code).toBe("INSUFFICIENT_EVIDENCE");
    const dir = await t.call("POST", `/companies/${id}/domains`, { url: "https://www.pagesjaunes.ca/x", evidenceNote: "x", signals: { nameMatch: true, phoneMatch: true }, action: "VALIDATE" });
    expect(dir.json.error.code).toBe("NOT_OFFICIAL_DOMAIN");
    const conflict = await t.call("POST", `/companies/${id}/domains`, { url: "electricite-domaine.ca", evidenceNote: "x", signals: { nameMatch: true, phoneMatch: true, identifierMatch: false }, action: "VALIDATE" });
    expect(conflict.json.error.code).toBe("CONFLICT_REVIEW_REQUIRED");
    const ok = await t.call("POST", `/companies/${id}/domains`, { url: "electricite-domaine.ca", evidenceNote: "Numéro RBQ et téléphone identiques en pied de page", evidenceUrl: "https://electricite-domaine.ca/contact", signals: { nameMatch: true, identifierMatch: true, phoneMatch: true }, action: "VALIDATE" });
    expect(ok.status).toBe(201);
    const d = await company(id);
    expect(d.company.web_status).toBe("OFFICIAL_SITE_FOUND");
    expect(d.company.web_confidence).toBe("HIGH");
    expect(d.domains[0].verified_at).toBeTruthy();
    expect(d.observations.some((o: any) => o.type === "DOMAIN_DECISION" && o.evidence_url)).toBe(true);
    // Un site connu ne devient jamais NO_SITE_FOUND.
    const c = d.company;
    const bad = await t.call("PATCH", `/companies/${id}`, { version: c.version, reason: "x", webStatus: "NO_SITE_FOUND" });
    expect(bad.json.error.code).toBe("KNOWN_SITE_EXISTS");
    expect(d.searchQueries.length).toBe(2);
    expect(d.searchQueries[0].links[0].url).toMatch(/^https:\/\/duckduckgo.com/);
  });
  it("aucun site identifié : validation exige une recherche consignée", async () => {
    const id = await newCompany("Plomberie Sans Recherche inc.");
    const c = (await company(id)).company;
    const r = await t.call("PATCH", `/companies/${id}`, { version: c.version, reason: "x", webStatus: "NO_SITE_FOUND", webStatusValidated: true });
    expect(r.json.error.code).toBe("SEARCH_EVIDENCE_REQUIRED");
  });
});

describe("AC09 — parcours complet et KPI exacts", () => {
  it("prospect → validation → contact manuel → démo → proposition → gagné", async () => {
    const id = await newCompany("Parcours Complet Toitures inc.", { rbqNumber: "9100-0000-01" });
    await prepareProspect(id);
    const daily = (await t.call("GET", "/daily?scope=real")).json.data;
    expect(daily.queue.some((q: any) => q.company.id === id)).toBe(true);
    const entry = daily.queue.find((q: any) => q.company.id === id);
    expect(entry.script.observation).toBe("Je n'ai pas trouvé votre site, est-ce que vous en avez un ?");
    expect(entry.reasons.length).toBeGreaterThan(0);
    // Appel enregistré : opportunité ouverte en « Contacté ».
    const act = await t.call("POST", "/activities", { companyId: id, type: "CALL", result: "INTERESTED", note: "Intéressé par une maquette", nextTask: { title: "Planifier démo", dueAt: "2026-12-10T15:00:00.000Z", channel: "PHONE" } });
    expect(act.status).toBe(201);
    const oppId = act.json.data.opportunityId;
    let opp = (await t.call("GET", `/opportunities?companyId=${id}`)).json.data[0];
    expect(opp.stage).toBe("CONTACTED");
    const step = async (stage: string, extra: Record<string, unknown> = {}) => {
      const r = await t.call("PATCH", `/opportunities/${oppId}`, { version: opp.version, stage, ...extra });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      opp = r.json.data;
    };
    await step("INTERESTED");
    await step("DEMO_PLANNED", { demoUrl: "https://demo-privee.example/abc" });
    // Concurrence : version périmée → 409.
    const stale = await t.call("PATCH", `/opportunities/${oppId}`, { version: 1, stage: "DEMO_PRESENTED" });
    expect(stale.status).toBe(409);
    await step("DEMO_PRESENTED");
    const prop = await t.call("POST", "/proposals", { opportunityId: oppId, offerId: "off_plus", status: "SENT", demoUrl: "https://demo-privee.example/abc", idempotencyKey: key("prp") });
    expect(prop.status).toBe(201);
    await step("QUOTE_SENT");
    const missing = await t.call("PATCH", `/opportunities/${oppId}`, { version: opp.version, stage: "WON" });
    expect(missing.json.error.code).toBe("WON_FIELDS_REQUIRED");
    await step("WON", { offerId: "off_plus", paymentMode: "VIREMENT", signedAt: new Date().toISOString() });
    expect(opp.one_time_cents).toBe(250000);
    expect(opp.monthly_cents).toBe(29900);
    expect(JSON.parse(opp.offer_snapshot_json).name).toBe("Plus");
    const pr = (await t.call("GET", `/proposals?opportunityId=${oppId}`)).json.data[0];
    expect((await t.call("PATCH", `/proposals/${pr.id}`, { version: pr.version, status: "ACCEPTED" })).status).toBe(200);
    // L'offre modifiée ensuite ne change pas l'instantané.
    const off = (await t.call("GET", "/offers")).json.data.find((o: any) => o.id === "off_plus");
    await t.call("PATCH", "/offers/off_plus", { version: off.version, oneTimeCents: 999900 });
    expect(JSON.parse((await t.call("GET", `/opportunities?companyId=${id}`)).json.data[0].offer_snapshot_json).oneTimeCents).toBe(250000);
    // Client remporté : sort de la file.
    expect((await t.call("GET", "/daily?scope=real")).json.data.queue.some((q: any) => q.company.id === id)).toBe(false);
    // KPI exacts (données réelles uniquement).
    const rep = (await t.call("GET", "/reports?scope=real")).json.data;
    expect(rep.revenue.signedOneTimeCents).toBe(250000);
    expect(rep.revenue.mrrCents).toBe(29900);
    expect(rep.revenue.arrCents).toBe(29900 * 12);
    expect(rep.funnel.signRate).toMatchObject({ numerator: 1, denominator: 1, value: 1 });
    expect(rep.funnel.responseRate).toMatchObject({ numerator: 1, denominator: 1 });
    expect(rep.funnel.proposalConversion).toMatchObject({ numerator: 1, denominator: 1 });
    expect(rep.funnel.stages.find((s: any) => s.stage === "WON").reached).toBe(1);
    const demo = (await t.call("GET", "/reports?scope=demo")).json.data;
    expect(demo.revenue.signedOneTimeCents).toBe(0);
    expect(demo.funnel.signRate.value).toBeNull();
    const dash = (await t.call("GET", "/dashboard")).json.data;
    expect(dash.revenue.mrrCents).toBe(29900);
  });

  it("LOST exige un motif, réouverture explicite seulement, une seule opportunité active", async () => {
    const id = await newCompany("Perdu Puis Rouvert inc.");
    const o = (await t.call("POST", "/opportunities", { companyId: id })).json.data;
    expect((await t.call("POST", "/opportunities", { companyId: id })).status).toBe(409);
    expect((await t.call("PATCH", `/opportunities/${o.id}`, { version: 1, stage: "LOST" })).json.error.code).toBe("LOSS_REASON_REQUIRED");
    expect((await t.call("PATCH", `/opportunities/${o.id}`, { version: 1, stage: "LOST", lossReason: "Pas de budget" })).status).toBe(200);
    expect((await t.call("PATCH", `/opportunities/${o.id}`, { version: 2, stage: "TO_REVIEW" })).json.error.code).toBe("REOPEN_REQUIRED");
    expect((await t.call("PATCH", `/opportunities/${o.id}`, { version: 2, stage: "TO_REVIEW", reopen: true })).status).toBe(200);
  });

  it("tâches : terminer, reporter, annuler ; retard visible", async () => {
    const id = await newCompany("Tâches Démo inc.");
    const tk = (await t.call("POST", "/tasks", { companyId: id, title: "Relancer", channel: "INTERNAL", dueAt: "2020-01-01T15:00:00.000Z" })).json.data;
    const overdue = (await t.call("GET", "/tasks?due=overdue")).json.data;
    expect(overdue.some((x: any) => x.id === tk.id && x.overdue === 1)).toBe(true);
    expect((await t.call("PATCH", `/tasks/${tk.id}`, { version: 1, action: "POSTPONE", dueAt: "2030-01-01T15:00:00.000Z" })).status).toBe(200);
    expect((await t.call("PATCH", `/tasks/${tk.id}`, { version: 2, action: "COMPLETE" })).json.data.status).toBe("DONE");
    expect((await t.call("PATCH", `/tasks/${tk.id}`, { version: 2, action: "CANCEL" })).status).toBe(409);
  });

  it("communication entrante sans relance automatique", async () => {
    const id = await newCompany("Entrant inc.");
    const r = await t.call("POST", "/activities", { companyId: id, type: "INBOUND", direction: "INBOUND", note: "Appel reçu" });
    expect(r.status).toBe(201);
    expect((await company(id)).tasks).toHaveLength(0);
  });
});

describe("AC10 — refus/exclusion immédiats", () => {
  it("exclusion globale : tâches annulées, actions bloquées", async () => {
    const id = await newCompany("Exclusion Immédiate inc.");
    await prepareProspect(id);
    await t.call("POST", "/tasks", { companyId: id, title: "Appeler", channel: "PHONE", dueAt: "2027-01-01T15:00:00.000Z" });
    await t.call("POST", "/tasks", { companyId: id, title: "Note interne", channel: "INTERNAL", dueAt: "2027-01-01T15:00:00.000Z" });
    const act = await t.call("POST", "/activities", { companyId: id, type: "CALL", result: "EXCLUSION", note: "Ne plus appeler" });
    expect(act.status).toBe(201);
    const d = await company(id);
    expect(d.tasks.filter((x: any) => x.status === "OPEN")).toHaveLength(0);
    expect(d.eligibility.phone.allowed).toBe(false);
    expect((await t.call("POST", "/activities", { companyId: id, type: "CALL" })).json.error.code).toBe("SUPPRESSED");
    expect((await t.call("POST", "/tasks", { companyId: id, title: "x", channel: "PHONE", dueAt: "2027-01-01T15:00:00.000Z" })).json.error.code).toBe("SUPPRESSED");
    expect((await t.call("POST", `/companies/${id}/draft`, { channel: "PHONE" })).status).toBe(403);
    expect((await t.call("GET", "/daily?scope=real")).json.data.queue.some((q: any) => q.company.id === id)).toBe(false);
  });
  it("refus téléphonique : canal bloqué, autre canal non concerné par l'exclusion", async () => {
    const id = await newCompany("Refus Téléphone inc.");
    await prepareProspect(id);
    await t.call("POST", "/activities", { companyId: id, type: "CALL", result: "REFUSED", note: "Refus" });
    const d = await company(id);
    expect(d.suppressions.some((s: any) => s.channel === "PHONE")).toBe(true);
    expect(d.suppressions.some((s: any) => s.channel === "ALL")).toBe(false);
  });
});

describe("AC11 — courriel inconnu/expiré/révoqué interdit (serveur direct)", () => {
  it("chaque condition est contrôlée côté serveur", async () => {
    const id = await newCompany("Courriel Conforme inc.");
    await prepareProspect(id);
    expect((await t.call("POST", `/companies/${id}/contacts`, { type: "EMAIL", value: "jean.tremblay@exemple.ca", businessVerified: true })).json.error.code).toBe("EMAIL_NOT_GENERIC");
    const ct = await t.call("POST", `/companies/${id}/contacts`, { type: "EMAIL", value: "info@courriel-conforme.ca", businessVerified: true, evidenceUrl: "https://courriel-conforme.ca/contact" });
    const contactId = ct.json.data.id;
    // Consentement inconnu
    let r = await t.call("POST", `/companies/${id}/draft`, { channel: "EMAIL" });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("CHANNEL_NOT_ALLOWED");
    expect((await t.call("POST", "/activities", { companyId: id, type: "EMAIL_MANUAL" })).status).toBe(403);
    // Consentement vérifié mais identification non configurée
    await t.call("POST", `/companies/${id}/permissions`, { contactId, channel: "EMAIL", basis: "IMPLIED_PUBLISHED", evidenceRef: "Courriel publié sans mention de refus, pertinent pour le rôle", status: "VERIFIED", expiresAt: "2030-01-01T00:00:00.000Z" });
    r = await t.call("POST", `/companies/${id}/draft`, { channel: "EMAIL" });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.json.error.details)).toContain("identification");
    await t.call("PATCH", "/settings", { key: "sender", value: SENDER });
    r = await t.call("POST", `/companies/${id}/draft`, { channel: "EMAIL" });
    expect(r.status).toBe(200);
    expect(r.json.data.sendable).toBe(false);
    expect(r.json.data.body).toContain(SENDER.unsubscribeText);
    // Expiré
    await t.db.prepare("UPDATE contact_permissions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE company_id = ?").bind(id).run();
    expect((await t.call("POST", `/companies/${id}/draft`, { channel: "EMAIL" })).status).toBe(403);
    // Révoqué → exclusion courriel
    await t.db.prepare("UPDATE contact_permissions SET expires_at = '2030-01-01T00:00:00.000Z' WHERE company_id = ?").bind(id).run();
    expect((await t.call("POST", `/companies/${id}/draft`, { channel: "EMAIL" })).status).toBe(200);
    await t.call("POST", `/companies/${id}/permissions`, { contactId, channel: "EMAIL", basis: "EXPRESS_CONSENT", evidenceRef: "Retrait reçu par courriel", status: "REVOKED" });
    expect((await t.call("POST", `/companies/${id}/draft`, { channel: "EMAIL" })).status).toBe(403);
    expect((await company(id)).suppressions.some((s: any) => s.channel === "EMAIL")).toBe(true);
  });
});
