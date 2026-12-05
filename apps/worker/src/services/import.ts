/**
 * Import RBQ par lots (§3.1).
 * Invariants :
 *  - upsert déterministe par NEQ valide puis par licence RBQ ; jamais par nom seul ;
 *  - conflits (NEQ divergents, licence liée à une autre entité) → revue, ligne non appliquée ;
 *  - homonymes (même nom, même municipalité, identifiants différents) → fiche distincte + revue ;
 *  - champs CRM (notes, statuts, score manuel, exclusions, opportunités) jamais modifiés ;
 *  - lot rejoué (même numéro, même somme de contrôle) → résultat mémorisé, aucun doublon ;
 *  - un identifiant sur la liste d'exclusion reste exclu (pas de résurrection).
 */
import { canonicalJson, companyNameKey, computePriority, nowIso, searchKey, tradeFromCategories, type RbqRecord } from "@rwp/shared";
import type { Db } from "../db/index.js";
import { json } from "../db/index.js";
import type { Env } from "../env.js";
import { badRequest, conflict } from "../lib/errors.js";
import { newId, sha256Hex } from "../lib/ids.js";
import { hmacHex } from "../security/hmac.js";
import { externalIdHashInput } from "./suppression.js";
import { type Settings, weightsOf } from "./settings.js";

export interface BatchCounters {
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  conflicts: number;
  homonyms: number;
  errors: number;
  suppressedOnImport: number;
}
export const emptyCounters = (): BatchCounters => ({ rows: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, homonyms: 0, errors: 0, suppressedOnImport: 0 });

export function addCounters(a: BatchCounters, b: BatchCounters): BatchCounters {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof BatchCounters)[]) out[k] = (a[k] ?? 0) + b[k];
  return out;
}

async function lookupChunks<T>(db: Db, sqlPrefix: string, values: string[], extra: unknown[] = []): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < values.length; i += 90) {
    const chunk = values.slice(i, i + 90);
    if (!chunk.length) continue;
    out.push(...(await db.all<T>(`${sqlPrefix} (${chunk.map(() => "?").join(",")})`, ...extra, ...chunk)));
  }
  return out;
}

export interface ImportRow {
  id: string;
  status: string;
  checkpoint: number;
  counters_json: string;
  is_demo: number;
  source_id: string;
  expected_batches: number | null;
  expected_rows: number | null;
  snapshot_type: "FULL" | "PARTIAL";
}

export async function processBatch(
  db: Db,
  env: Env,
  settings: Settings,
  imp: ImportRow,
  batch: { batchNo: number; checksum: string; records: RbqRecord[]; errors: { rowNumber: number; code: string; detail: string }[] },
): Promise<{ result: BatchCounters; replayed: boolean }> {
  // Intégrité vérifiée avant tout (y compris pour un lot rejoué).
  const computed = await sha256Hex(canonicalJson({ records: batch.records, errors: batch.errors }));
  if (computed !== batch.checksum) throw badRequest("BATCH_CHECKSUM_INVALID", "Somme de contrôle du lot invalide.");
  const prior = await db.first<{ checksum: string; result_json: string }>("SELECT checksum, result_json FROM import_batches WHERE import_id = ? AND batch_no = ?", imp.id, batch.batchNo);
  if (prior) {
    if (prior.checksum !== batch.checksum) throw conflict("BATCH_CHECKSUM_MISMATCH", "Ce lot a déjà été importé avec un contenu différent.");
    return { result: json(prior.result_json, emptyCounters()), replayed: true };
  }
  if (imp.status !== "CREATED" && imp.status !== "RUNNING") throw conflict("IMPORT_CLOSED", "Import terminé ou annulé.");
  if (batch.batchNo !== imp.checkpoint + 1) {
    throw conflict("BATCH_OUT_OF_ORDER", `Lot attendu : ${imp.checkpoint + 1}.`, { expectedBatchNo: imp.checkpoint + 1 });
  }

  const ts = nowIso();
  const counters = emptyCounters();
  counters.rows = batch.records.length + batch.errors.length;
  counters.errors = batch.errors.length;
  const stmts: D1PreparedStatement[] = [];
  // Garde de concurrence : la clé primaire (import_id, batch_no) fait échouer un doublon parallèle.
  const batchStmtIndex = stmts.length;
  stmts.push(db.prepare("INSERT INTO import_batches (import_id, batch_no, checksum, row_count, result_json, created_at) VALUES (?, ?, ?, ?, '{}', ?)", imp.id, batch.batchNo, batch.checksum, counters.rows, ts));

  const rbqs = [...new Set(batch.records.map((r) => r.rbqNumber))];
  const neqs = [...new Set(batch.records.map((r) => r.neq).filter((x): x is string => !!x))];
  const licRows = await lookupChunks<{ rbq_number: string; company_id: string; id: string }>(db, "SELECT rbq_number, company_id, id FROM licenses WHERE rbq_number IN", rbqs);
  const neqRows = await lookupChunks<{ value_normalized: string; company_id: string }>(db, "SELECT value_normalized, company_id FROM external_ids WHERE kind = 'NEQ' AND value_normalized IN", neqs);
  const licMap = new Map(licRows.map((r) => [r.rbq_number, { companyId: r.company_id, licenseId: r.id }]));
  const neqMap = new Map(neqRows.map((r) => [r.value_normalized, r.company_id]));
  const knownCompanyIds = [...new Set([...licRows.map((r) => r.company_id), ...neqRows.map((r) => r.company_id)])];
  const companyNeq = new Map(
    (await lookupChunks<{ company_id: string; value_normalized: string }>(db, "SELECT company_id, value_normalized FROM external_ids WHERE kind = 'NEQ' AND company_id IN", knownCompanyIds)).map((r) => [r.company_id, r.value_normalized]),
  );
  const companyFields = new Map(
    (await lookupChunks<{ id: string; legal_name: string; trade_name: string | null; municipality: string | null; region: string | null; postal_prefix: string | null; primary_trade: string | null; deleted_at: string | null }>(
      db,
      "SELECT id, legal_name, trade_name, municipality, region, postal_prefix, primary_trade, deleted_at FROM companies WHERE id IN",
      knownCompanyIds,
    )).map((r) => [r.id, r]),
  );
  const nameKeys = [...new Set(batch.records.map((r) => companyNameKey(r.legalName)))];
  const nameRows = await lookupChunks<{ id: string; name_key: string; municipality_search: string | null }>(
    db,
    "SELECT id, name_key, municipality_search FROM companies WHERE deleted_at IS NULL AND is_demo = ? AND name_key IN",
    nameKeys,
    [imp.is_demo],
  );
  const nameMap = new Map<string, string[]>();
  for (const r of nameRows) {
    const k = `${r.name_key}|${r.municipality_search ?? ""}`;
    nameMap.set(k, [...(nameMap.get(k) ?? []), r.id]);
  }
  // Liste d'exclusion hachée : identifiants externes déjà exclus.
  const hashFor = new Map<string, string>();
  for (const r of batch.records) {
    hashFor.set(`RBQ:${r.rbqNumber}`, await hmacHex(env, externalIdHashInput("RBQ", r.rbqNumber)));
    if (r.neq) hashFor.set(`NEQ:${r.neq}`, await hmacHex(env, externalIdHashInput("NEQ", r.neq)));
  }
  const supRows = await lookupChunks<{ external_id_hash: string; channel: string }>(db, "SELECT external_id_hash, channel FROM suppressions WHERE active = 1 AND external_id_hash IN", [...new Set(hashFor.values())]);
  const supByHash = new Map<string, Set<string>>();
  for (const s of supRows) supByHash.set(s.external_id_hash, (supByHash.get(s.external_id_hash) ?? new Set()).add(s.channel));

  const mapping = settings.categoryTradeMapping;
  const t = settings.targets;
  const review = (kind: string, companyId: string | null, related: string | null, row: number, detail: Record<string, unknown>) =>
    stmts.push(
      db.prepare(
        "INSERT INTO review_items (id, kind, company_id, related_company_id, import_id, detail_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)",
        newId("rev"),
        kind,
        companyId,
        related,
        imp.id,
        JSON.stringify({ rowNumber: row, ...detail }),
        ts,
      ),
    );
  const rowError = (row: number, code: string, detail: string) =>
    stmts.push(db.prepare("INSERT INTO import_errors (id, import_id, row_number, error_code, sanitized_detail, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId("ier"), imp.id, row, code, detail.slice(0, 300), ts));

  for (const e of batch.errors) rowError(e.rowNumber, e.code, e.detail);

  for (const r of batch.records) {
    const lic = licMap.get(r.rbqNumber);
    const neqCompany = r.neq ? neqMap.get(r.neq) : undefined;
    if (lic && neqCompany && lic.companyId !== neqCompany) {
      counters.conflicts += 1;
      rowError(r.rowNumber, "ID_CONFLICT", "Licence déjà liée à une autre entité que celle du NEQ.");
      review("ID_CONFLICT", lic.companyId, neqCompany, r.rowNumber, { reason: "LICENSE_LINKED_TO_OTHER_ENTITY" });
      continue;
    }
    const targetId = lic?.companyId ?? neqCompany;
    if (targetId) {
      const existingNeq = companyNeq.get(targetId);
      if (r.neq && existingNeq && existingNeq !== r.neq) {
        counters.conflicts += 1;
        rowError(r.rowNumber, "NEQ_DIVERGENT", "NEQ différent de celui déjà associé à la licence.");
        review("ID_CONFLICT", targetId, null, r.rowNumber, { reason: "NEQ_DIVERGENT" });
        continue;
      }
      const cur = companyFields.get(targetId);
      if (cur?.deleted_at) {
        rowError(r.rowNumber, "COMPANY_DELETED", "Entreprise supprimée : ligne ignorée.");
        counters.errors += 1;
        continue;
      }
      const trade = cur?.primary_trade ?? tradeFromCategories(r.categories.map((x) => x.code), mapping);
      const same =
        cur &&
        cur.legal_name === r.legalName &&
        (cur.trade_name ?? null) === r.tradeName &&
        (cur.municipality ?? null) === r.municipality &&
        (cur.region ?? null) === r.region &&
        (cur.postal_prefix ?? null) === r.postalPrefix &&
        lic;
      // Seuls les champs de source sont mis à jour ; les champs CRM sont préservés.
      stmts.push(
        db.prepare(
          `UPDATE companies SET legal_name = ?, trade_name = ?, search_name = ?, name_key = ?, municipality = ?, municipality_search = ?, region = ?, postal_prefix = ?,
             source_status = CASE WHEN source_status = 'MANUAL' THEN 'MANUAL' ELSE 'ACTIVE' END, source_date = COALESCE(?, source_date), primary_trade = ?, updated_at = ?
           WHERE id = ?`,
          r.legalName,
          r.tradeName,
          searchKey(`${r.legalName} ${r.tradeName ?? ""}`),
          companyNameKey(r.legalName),
          r.municipality,
          r.municipality ? searchKey(r.municipality) : null,
          r.region,
          r.postalPrefix,
          r.sourceDate,
          trade,
          ts,
          targetId,
        ),
      );
      if (r.neq && !existingNeq) {
        stmts.push(db.prepare("INSERT INTO external_ids (id, company_id, kind, value_normalized, value_source, source_id, created_at) VALUES (?, ?, 'NEQ', ?, ?, ?, ?)", newId("xid"), targetId, r.neq, r.neqSource, imp.source_id, ts));
        companyNeq.set(targetId, r.neq);
        neqMap.set(r.neq, targetId);
      }
      upsertLicense(db, stmts, imp, r, targetId, lic?.licenseId ?? null, ts);
      if (!lic) licMap.set(r.rbqNumber, { companyId: targetId, licenseId: "pending" });
      if (same) counters.unchanged += 1;
      else counters.updated += 1;
      continue;
    }

    // Nouvelle entreprise.
    const companyId = newId("cmp");
    const nk = companyNameKey(r.legalName);
    const muni = r.municipality ? searchKey(r.municipality) : null;
    const homonyms = nameMap.get(`${nk}|${muni ?? ""}`) ?? [];
    const trade = tradeFromCategories(r.categories.map((x) => x.code), mapping);
    const zone = r.municipality || r.region ? t.municipalities.map(searchKey).includes(muni ?? "") || (!!r.region && t.regions.map(searchKey).includes(searchKey(r.region))) : null;
    const score = computePriority({ webStatus: "UNCHECKED", webStatusValidated: false, tradeTargeted: trade ? t.trades.includes(trade) : null, zoneTargeted: zone, licenseActive: true }, weightsOf(settings));
    stmts.push(
      db.prepare(
        `INSERT INTO companies (id, legal_name, trade_name, search_name, name_key, municipality, municipality_search, region, postal_prefix, origin, is_demo, source_status, source_date,
           primary_trade, review_required, score_current, score_version, score_provisional, priority, evidence_coverage, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'IMPORT', ?, 'ACTIVE', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        companyId,
        r.legalName,
        r.tradeName,
        searchKey(`${r.legalName} ${r.tradeName ?? ""}`),
        nk,
        r.municipality,
        muni,
        r.region,
        r.postalPrefix,
        imp.is_demo,
        r.sourceDate,
        trade,
        homonyms.length ? 1 : 0,
        score.score,
        score.version,
        score.priority,
        score.evidenceCoverage,
        ts,
        ts,
      ),
    );
    if (r.neq) {
      stmts.push(db.prepare("INSERT INTO external_ids (id, company_id, kind, value_normalized, value_source, source_id, created_at) VALUES (?, ?, 'NEQ', ?, ?, ?, ?)", newId("xid"), companyId, r.neq, r.neqSource, imp.source_id, ts));
      neqMap.set(r.neq, companyId);
      companyNeq.set(companyId, r.neq);
    }
    upsertLicense(db, stmts, imp, r, companyId, null, ts);
    licMap.set(r.rbqNumber, { companyId, licenseId: "pending" });
    companyFields.set(companyId, { id: companyId, legal_name: r.legalName, trade_name: r.tradeName, municipality: r.municipality, region: r.region, postal_prefix: r.postalPrefix, primary_trade: trade, deleted_at: null });
    for (const h of homonyms) review("HOMONYM", companyId, h, r.rowNumber, { reason: "Même nom et même municipalité, identifiants différents : fiches distinctes." });
    if (homonyms.length) counters.homonyms += 1;
    nameMap.set(`${nk}|${muni ?? ""}`, [...homonyms, companyId]);
    const channels = new Set<string>();
    for (const key of [`RBQ:${r.rbqNumber}`, r.neq ? `NEQ:${r.neq}` : null]) {
      if (!key) continue;
      for (const ch of supByHash.get(hashFor.get(key)!) ?? []) channels.add(ch);
    }
    for (const ch of channels) {
      stmts.push(
        db.prepare(
          "INSERT INTO suppressions (id, company_id, channel, normalized_value_hash, external_id_hash, reason, created_at, actor_id, active) VALUES (?, ?, ?, NULL, NULL, 'Identifiant présent sur la liste d''exclusion (réimport)', ?, NULL, 1)",
          newId("sup"),
          companyId,
          ch,
          ts,
        ),
      );
    }
    if (channels.size) counters.suppressedOnImport += 1;
    counters.created += 1;
  }

  const newCounters = addCounters(json(imp.counters_json, emptyCounters()), counters);
  stmts[batchStmtIndex] = db.prepare(
    "INSERT INTO import_batches (import_id, batch_no, checksum, row_count, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    imp.id,
    batch.batchNo,
    batch.checksum,
    counters.rows,
    JSON.stringify(counters),
    ts,
  );
  stmts.push(
    db.prepare("UPDATE imports SET checkpoint = ?, status = 'RUNNING', counters_json = ?, updated_at = ? WHERE id = ? AND checkpoint = ?", batch.batchNo, JSON.stringify(newCounters), ts, imp.id, imp.checkpoint),
  );
  await db.batch(stmts);
  return { result: counters, replayed: false };
}

function upsertLicense(db: Db, stmts: D1PreparedStatement[], imp: ImportRow, r: RbqRecord, companyId: string, existingLicenseId: string | null, ts: string) {
  if (existingLicenseId && existingLicenseId !== "pending") {
    stmts.push(
      db.prepare("UPDATE licenses SET source_status = 'ACTIVE', source_label = ?, last_seen_at = ?, last_import_id = ?, rbq_number_source = ?, updated_at = ? WHERE id = ?", r.status, ts, imp.id, r.rbqNumberSource, ts, existingLicenseId),
      db.prepare("DELETE FROM license_categories WHERE license_id = ?", existingLicenseId),
    );
    for (const cat of r.categories) stmts.push(db.prepare("INSERT INTO license_categories (license_id, code, label) VALUES (?, ?, ?)", existingLicenseId, cat.code, cat.label));
    return;
  }
  if (existingLicenseId === "pending") return; // même licence répétée dans le lot : première occurrence retenue
  const licId = newId("lic");
  stmts.push(
    db.prepare(
      "INSERT INTO licenses (id, company_id, rbq_number, rbq_number_source, source_status, source_label, last_seen_at, last_import_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)",
      licId,
      companyId,
      r.rbqNumber,
      r.rbqNumberSource,
      r.status,
      ts,
      imp.id,
      ts,
      ts,
    ),
    db.prepare("INSERT INTO external_ids (id, company_id, kind, value_normalized, value_source, source_id, created_at) VALUES (?, ?, 'RBQ', ?, ?, ?, ?)", newId("xid"), companyId, r.rbqNumber, r.rbqNumberSource, imp.source_id, ts),
  );
  for (const cat of r.categories) stmts.push(db.prepare("INSERT INTO license_categories (license_id, code, label) VALUES (?, ?, ?)", licId, cat.code, cat.label));
}

/**
 * Finalisation. Instantané complet confirmé : licences non revues → « à vérifier »
 * (jamais révoquées ni supprimées). Import partiel : les absents ne changent jamais.
 */
export async function completeImport(db: Db, imp: ImportRow, confirmFull: boolean): Promise<{ markedToVerify: number }> {
  const done = imp.checkpoint + 1;
  if (imp.expected_batches != null && done !== imp.expected_batches) {
    throw conflict("IMPORT_INCOMPLETE", `Lots reçus ${done} / ${imp.expected_batches} : fichier incomplet, finalisation refusée.`, { received: done, expected: imp.expected_batches });
  }
  const counters = json<BatchCounters>(imp.counters_json, emptyCounters());
  if (imp.expected_rows != null && counters.rows !== imp.expected_rows) {
    throw conflict("IMPORT_ROWCOUNT_MISMATCH", `Lignes reçues ${counters.rows} / ${imp.expected_rows}.`);
  }
  const ts = nowIso();
  let marked = 0;
  if (imp.snapshot_type === "FULL") {
    if (!confirmFull) throw badRequest("FULL_SNAPSHOT_CONFIRMATION_REQUIRED", "Confirmer explicitement qu'il s'agit d'un instantané complet.");
    const res = await db.batch([
      db.prepare(
        `UPDATE licenses SET source_status = 'TO_VERIFY', updated_at = ?
         WHERE source_status = 'ACTIVE' AND (last_import_id IS NULL OR last_import_id != ?)
           AND company_id IN (SELECT id FROM companies WHERE is_demo = ? AND origin IN ('IMPORT','DEMO'))`,
        ts,
        imp.id,
        imp.is_demo,
      ),
      db.prepare(
        `UPDATE companies SET source_status = 'TO_VERIFY', updated_at = ?
         WHERE is_demo = ? AND origin IN ('IMPORT','DEMO') AND source_status = 'ACTIVE'
           AND NOT EXISTS (SELECT 1 FROM licenses l WHERE l.company_id = companies.id AND l.source_status = 'ACTIVE')`,
        ts,
        imp.is_demo,
      ),
    ]);
    marked = res[0]!.meta.changes ?? 0;
  }
  await db.run(
    "UPDATE imports SET status = 'COMPLETED', finished_at = ?, updated_at = ?, counters_json = ? WHERE id = ?",
    ts,
    ts,
    JSON.stringify({ ...counters, markedToVerify: marked }),
    imp.id,
  );
  return { markedToVerify: marked };
}
