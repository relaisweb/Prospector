import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeFixture } from "../../scripts/import-rbq/make-fixture.js";
import { batchChecksum, buildBatches, inspectFile } from "../../scripts/import-rbq/lib.js";
import { FIXTURE_MAPPING } from "../../scripts/import-rbq/make-fixture.js";
import { setup, key, type TestCtx } from "../helpers/env.js";
import { fullImport, sendBatches, startImport } from "../helpers/import.js";

const FIX = join(import.meta.dirname, "..", "fixtures", "rbq-synthetique-100.csv");
const LATIN1 = join(import.meta.dirname, "..", "fixtures", "rbq-synthetique-latin1.csv");
let t: TestCtx;
const tmp = mkdtempSync(join(tmpdir(), "rwp-"));
const count = async (sql: string, ...p: unknown[]) => ((await t.db.prepare(sql).bind(...p).first<{ n: number }>()) ?? { n: 0 }).n;

beforeAll(async () => {
  t = await setup();
});
afterAll(async () => t.dispose());

describe("AC02 — import de 100 lignes, erreurs, répétition sans doublon, préservation CRM", () => {
  let firstCompanyId = "";
  it("import initial : erreurs rapportées et homonymes en revue", async () => {
    const imp = await fullImport(t, FIX);
    expect(imp.status).toBe("COMPLETED");
    expect(imp.counters.rows).toBe(100);
    const codes = Object.fromEntries(imp.errorCounts.map((e: any) => [e.error_code, e.n]));
    expect(codes).toMatchObject({ RBQ_INVALID: 1, NEQ_INVALID: 1, NAME_MISSING: 1, DUPLICATE_IN_FILE: 1 });
    expect(imp.counters.created).toBe(96);
    expect(imp.counters.homonyms).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM companies")).toBe(96);
    expect(await count("SELECT COUNT(*) AS n FROM review_items WHERE kind = 'HOMONYM'")).toBe(1);
    // Zéros initiaux préservés, valeur source conservée.
    const lic = await t.db.prepare("SELECT rbq_number, rbq_number_source, company_id FROM licenses WHERE rbq_number = '0012345601'").first<any>();
    expect(lic.rbq_number_source).toBe("0012-3456-01");
    firstCompanyId = lic.company_id;
    // Aucune coordonnée importée (en-tête Téléphone exclu).
    expect(await count("SELECT COUNT(*) AS n FROM contacts")).toBe(0);
    // Erreurs sans données superflues.
    const err = await t.db.prepare("SELECT sanitized_detail FROM import_errors WHERE error_code = 'RBQ_INVALID'").first<any>();
    expect(err.sanitized_detail).not.toContain("ABC-12");
  });

  it("répétition : aucun doublon, champs CRM préservés", async () => {
    const c = (await t.call("GET", `/companies/${firstCompanyId}`)).json.data.company;
    expect((await t.call("PATCH", `/companies/${firstCompanyId}`, { version: c.version, reason: "Note test", notes: "Note CRM à préserver", verified: true })).status).toBe(200);
    expect((await t.call("POST", "/opportunities", { companyId: firstCompanyId })).status).toBe(201);
    const imp2 = await fullImport(t, FIX);
    expect(imp2.counters.created).toBe(0);
    expect(imp2.counters.updated + imp2.counters.unchanged).toBe(96);
    expect(await count("SELECT COUNT(*) AS n FROM companies")).toBe(96);
    expect(await count("SELECT COUNT(*) AS n FROM licenses")).toBe(96);
    expect(await count("SELECT COUNT(*) AS n FROM external_ids")).toBe(96 + (await count("SELECT COUNT(*) AS n FROM external_ids WHERE kind='NEQ'")));
    const after = (await t.call("GET", `/companies/${firstCompanyId}`)).json.data;
    expect(after.company.notes).toBe("Note CRM à préserver");
    expect(after.company.verified_at).not.toBeNull();
    expect(after.opportunities).toHaveLength(1);
    expect(await count("SELECT COUNT(*) AS n FROM review_items WHERE kind = 'HOMONYM'")).toBe(1);
  });

  it("lot rejoué : résultat mémorisé ; contenu différent refusé", async () => {
    const { id } = await startImport(t, FIX);
    const first = await sendBatches(t, FIX, id, { max: 1 });
    expect(first[0].replayed).toBe(false);
    const again = await sendBatches(t, FIX, id, { max: 1 });
    expect(again[0].replayed).toBe(true);
    const info = await inspectFile(FIX);
    const gen = buildBatches(FIX, info, FIXTURE_MAPPING, 25);
    const b0 = (await gen.next()).value!;
    const tampered = { ...b0, records: b0.records.slice(1) };
    expect((await t.call("POST", `/imports/${id}/batches`, tampered)).json.error.code).toBe("BATCH_CHECKSUM_INVALID");
    const resigned = { ...tampered, checksum: batchChecksum(tampered.records, tampered.errors) };
    expect((await t.call("POST", `/imports/${id}/batches`, resigned)).json.error.code).toBe("BATCH_CHECKSUM_MISMATCH");
  });

  it("encodage Windows-1252 importé correctement", async () => {
    const imp = await fullImport(t, LATIN1);
    expect(imp.status).toBe("COMPLETED");
    const c = await t.db.prepare("SELECT municipality FROM companies WHERE municipality LIKE 'L%vis' LIMIT 1").first<any>();
    expect(c.municipality).toBe("Lévis");
  });
});

describe("AC03 — reprise après interruption ; un import partiel ne change pas les absents", () => {
  it("interruption puis reprise depuis le point de contrôle", async () => {
    const path = join(tmp, "resume.csv");
    writeFileSync(path, makeFixture(60, { offset: 500 }));
    const { id, report } = await startImport(t, path, { batchSize: 10 });
    await sendBatches(t, path, id, { max: 2, batchSize: 10 });
    let imp = (await t.call("GET", `/imports/${id}`)).json.data;
    expect(imp.checkpoint).toBe(1);
    expect((await t.call("POST", `/imports/${id}/complete`, {})).json.error.code).toBe("IMPORT_INCOMPLETE");
    // Lot hors séquence refusé.
    const info = await inspectFile(path);
    const all = [];
    for await (const b of buildBatches(path, info, FIXTURE_MAPPING, 10)) all.push(b);
    expect((await t.call("POST", `/imports/${id}/batches`, all[4])).json.error.code).toBe("BATCH_OUT_OF_ORDER");
    // Reprise : on renvoie tout à partir du début ; les lots déjà reçus sont ignorés.
    for (const b of all) await t.call("POST", `/imports/${id}/batches`, b);
    imp = (await t.call("GET", `/imports/${id}`)).json.data;
    expect(imp.checkpoint).toBe(report.batches - 1);
    expect((await t.call("POST", `/imports/${id}/complete`, {})).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM licenses WHERE last_import_id = ?", id)).toBe(report.validRows);
  });

  it("partiel : licences absentes inchangées ; complet confirmé : absentes « à vérifier »", async () => {
    const subset = join(tmp, "subset.csv");
    writeFileSync(subset, makeFixture(5, { offset: 500 }));
    await fullImport(t, subset, { snapshot: "PARTIAL" });
    expect(await count("SELECT COUNT(*) AS n FROM licenses WHERE source_status = 'TO_VERIFY'")).toBe(0);
    const { id } = await startImport(t, subset, { snapshot: "FULL" });
    await sendBatches(t, subset, id);
    expect((await t.call("POST", `/imports/${id}/complete`, { confirmFullSnapshot: false })).json.error.code).toBe("FULL_SNAPSHOT_CONFIRMATION_REQUIRED");
    const done = await t.call("POST", `/imports/${id}/complete`, { confirmFullSnapshot: true });
    expect(done.json.data.markedToVerify).toBeGreaterThan(0);
    // Jamais de suppression : les entreprises restent.
    expect(await count("SELECT COUNT(*) AS n FROM licenses WHERE source_status = 'TO_VERIFY'")).toBe(done.json.data.markedToVerify);
    expect(await count("SELECT COUNT(*) AS n FROM companies WHERE deleted_at IS NOT NULL")).toBe(0);
  });
});

describe("AC04 — identifiants contradictoires et homonymes en revue, jamais fusionnés", () => {
  it("licence liée à une autre entité que le NEQ → conflit", async () => {
    const a = makeFixture(2, { offset: 900 }).split("\r\n");
    // Ligne 1 : licence L1/NEQ N1 ; ligne 2 : licence L2/NEQ N2. Puis on croise L1 avec N2.
    const p1 = join(tmp, "base.csv");
    writeFileSync(p1, [a[0], a[1], a[2]].join("\r\n") + "\r\n");
    await fullImport(t, p1);
    const cols1 = a[1]!.split(";");
    const cols2 = a[2]!.split(";");
    expect(cols2[2]).not.toBe("");
    const crossed = [...cols1];
    crossed[2] = cols2[2]!; // NEQ de l'entité 2 sur la licence de l'entité 1
    const p2 = join(tmp, "crossed.csv");
    writeFileSync(p2, [a[0], crossed.join(";")].join("\r\n") + "\r\n");
    const before = await count("SELECT COUNT(*) AS n FROM companies");
    const imp = await fullImport(t, p2);
    expect(imp.counters.conflicts).toBe(1);
    expect(imp.reviews.some((r: any) => r.kind === "ID_CONFLICT")).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM companies")).toBe(before);
  });

  it("NEQ divergent sur une licence connue → conflit", async () => {
    const a = makeFixture(2, { offset: 950 }).split("\r\n");
    const p1 = join(tmp, "base2.csv");
    writeFileSync(p1, [a[0], a[1]].join("\r\n") + "\r\n");
    await fullImport(t, p1);
    const cols = a[1]!.split(";");
    expect(cols[2]).not.toBe("");
    cols[2] = "1199999999";
    const p2 = join(tmp, "divergent.csv");
    writeFileSync(p2, [a[0], cols.join(";")].join("\r\n") + "\r\n");
    const imp = await fullImport(t, p2);
    expect(imp.errorCounts.find((e: any) => e.error_code === "NEQ_DIVERGENT")?.n).toBe(1);
  });

  it("ajout manuel d'un nom identique dans la même ville → doublon potentiel signalé", async () => {
    const r1 = await t.call("POST", "/companies", { legalName: "Construction Homonyme inc.", municipality: "Québec" });
    expect(r1.status).toBe(409);
    expect(r1.json.error.code).toBe("POSSIBLE_DUPLICATE");
    const r2 = await t.call("POST", "/companies", { legalName: "Construction Homonyme inc.", municipality: "Québec", confirmPossibleDuplicate: true });
    expect(r2.status).toBe(201);
    expect(await count("SELECT COUNT(*) AS n FROM review_items WHERE kind = 'MANUAL_DUPLICATE' AND company_id = ?", r2.json.data.id)).toBeGreaterThan(0);
  });
});

describe("AC10 (réimport) — une exclusion n'est jamais réactivée", () => {
  it("exclusion conservée au réimport et après purge + réimport", async () => {
    const p = join(tmp, "excl.csv");
    writeFileSync(p, makeFixture(3, { offset: 700 }));
    await fullImport(t, p);
    const lic = await t.db.prepare("SELECT company_id FROM licenses WHERE rbq_number = ?").bind("63001700" + "01").first<any>();
    const companyId = lic.company_id;
    await t.call("POST", "/tasks", { companyId, title: "Rappeler", channel: "PHONE", dueAt: "2027-01-10T15:00:00.000Z" });
    const s = await t.call("POST", `/companies/${companyId}/suppressions`, { channel: "ALL", reason: "Demande de ne plus être contacté" });
    expect(s.status).toBe(201);
    expect(s.json.data.cancelledTasks).toBe(1);
    await fullImport(t, p);
    expect(await count("SELECT COUNT(*) AS n FROM suppressions WHERE company_id = ? AND active = 1 AND channel = 'ALL'", companyId)).toBeGreaterThan(0);
    expect(await count("SELECT COUNT(*) AS n FROM tasks WHERE company_id = ? AND status = 'OPEN'", companyId)).toBe(0);
    // Purge administrateur puis réimport : la nouvelle fiche est exclue d'office.
    expect((await t.call("DELETE", `/companies/${companyId}?reason=Demande%20de%20retrait`)).status).toBe(200);
    const imp = await fullImport(t, p);
    expect(imp.counters.suppressedOnImport).toBe(1);
    const again = await t.db.prepare("SELECT company_id FROM licenses WHERE rbq_number = ?").bind("6300170001").first<any>();
    expect(again.company_id).not.toBe(companyId);
    expect(await count("SELECT COUNT(*) AS n FROM suppressions WHERE company_id = ? AND channel = 'ALL' AND active = 1", again.company_id)).toBe(1);
  });
});

describe("validation de schéma", () => {
  it("mapping incomplet refusé", async () => {
    const r = await t.call("POST", "/imports", { checksum: "a".repeat(64), snapshotType: "PARTIAL", mapping: { legal_name: "Nom" }, expectedRows: 1, expectedBatches: 1, idempotencyKey: key() });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("MAPPING_INCOMPLETE");
  });
});
