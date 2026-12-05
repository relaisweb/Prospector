/** Imports RBQ : création, lots idempotents, finalisation, historique, aperçu. */
import { Hono } from "hono";
import { nowIso, schemas, validateMapping, type RbqRecord } from "@rwp/shared";
import { z } from "zod";
import { json } from "../db/index.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { body } from "../lib/validate.js";
import { requireAdmin } from "../security/auth.js";
import type { AppBindings } from "../types.js";
import { auditStmt } from "../services/audit-log.js";
import { completeImport, processBatch, type ImportRow } from "../services/import.js";
import { loadSettings } from "../services/settings.js";

export const importsRoutes = new Hono<AppBindings>();

importsRoutes.get("/imports", async (c) => {
  const rows = await c.get("db").all<Record<string, unknown>>(
    "SELECT i.*, s.name AS source_name FROM imports i JOIN sources s ON s.id = i.source_id ORDER BY i.started_at DESC LIMIT 100",
  );
  return c.json({ data: rows.map((r) => ({ ...r, counters: json(r.counters_json, {}), mapping: json(r.mapping_json, {}) })) });
});

importsRoutes.get("/imports/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const imp = await db.first<Record<string, unknown>>("SELECT i.*, s.name AS source_name FROM imports i JOIN sources s ON s.id = i.source_id WHERE i.id = ?", id);
  if (!imp) throw notFound("Import");
  const [errors, errorCounts, reviews] = await Promise.all([
    db.all("SELECT row_number, error_code, sanitized_detail FROM import_errors WHERE import_id = ? ORDER BY row_number LIMIT 200", id),
    db.all("SELECT error_code, COUNT(*) AS n FROM import_errors WHERE import_id = ? GROUP BY error_code ORDER BY n DESC", id),
    db.all("SELECT id, kind, company_id, related_company_id, detail_json, status FROM review_items WHERE import_id = ? ORDER BY created_at LIMIT 200", id),
  ]);
  return c.json({ data: { ...imp, counters: json(imp.counters_json, {}), mapping: json(imp.mapping_json, {}), errors, errorCounts, reviews } });
});

importsRoutes.post("/imports", requireAdmin, async (c) => {
  const db = c.get("db");
  const input = await body(c, schemas.ImportCreate);
  const existing = await db.first<{ id: string }>("SELECT id FROM imports WHERE idempotency_key = ?", input.idempotencyKey);
  if (existing) return c.json({ data: { id: existing.id, idempotent: true } });
  const headers = Object.values(input.mapping).filter((x): x is string => !!x);
  const check = validateMapping(headers, input.mapping);
  if (!check.ok) throw badRequest(check.code, check.message);
  const id = newId("imp");
  const ts = nowIso();
  const sourceId = input.isDemo ? "src_demo" : "src_rbq";
  await db.batch([
    db.prepare(
      `INSERT INTO imports (id, source_id, file_name, checksum, snapshot_type, source_license, source_date, status, is_demo, mapping_json, expected_rows, expected_batches,
         counters_json, checkpoint, idempotency_key, created_by, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, ?, '{}', -1, ?, ?, ?, ?)`,
      id,
      sourceId,
      input.fileName ?? null,
      input.checksum,
      input.snapshotType,
      input.sourceLicense ?? null,
      input.sourceDate ?? null,
      input.isDemo,
      JSON.stringify(input.mapping),
      input.expectedRows,
      input.expectedBatches,
      input.idempotencyKey,
      c.get("user").id,
      ts,
      ts,
    ),
    auditStmt(db, c.get("user").id, "import.create", "import", id, { snapshotType: input.snapshotType, expectedRows: input.expectedRows, isDemo: input.isDemo }, c.get("requestId")),
  ]);
  return c.json({ data: { id, checkpoint: -1 } }, 201);
});

importsRoutes.post("/imports/:id/batches", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const input = await body(c, schemas.ImportBatch);
  const imp = await db.first<ImportRow>("SELECT * FROM imports WHERE id = ?", id);
  if (!imp) throw notFound("Import");
  const settings = await loadSettings(db, c.env);
  const r = await processBatch(db, c.env, settings, imp, { ...input, records: input.records as RbqRecord[] });
  return c.json({ data: { batchNo: input.batchNo, replayed: r.replayed, result: r.result } });
});

importsRoutes.post("/imports/:id/complete", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const input = await body(c, schemas.ImportComplete);
  const imp = await db.first<ImportRow>("SELECT * FROM imports WHERE id = ?", id);
  if (!imp) throw notFound("Import");
  if (imp.status === "COMPLETED") throw conflict("IMPORT_CLOSED", "Import déjà finalisé.");
  if (imp.status !== "RUNNING" && imp.status !== "CREATED") throw conflict("IMPORT_CLOSED", "Import fermé.");
  const r = await completeImport(db, imp, input.confirmFullSnapshot);
  await db.batch([auditStmt(db, c.get("user").id, "import.complete", "import", id, r, c.get("requestId"))]);
  return c.json({ data: { id, status: "COMPLETED", ...r } });
});

importsRoutes.post("/imports/:id/cancel", requireAdmin, async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const r = await db.run("UPDATE imports SET status = 'CANCELLED', finished_at = ?, updated_at = ? WHERE id = ? AND status IN ('CREATED','RUNNING')", nowIso(), nowIso(), id);
  if (!r.meta.changes) throw conflict("IMPORT_CLOSED", "Import introuvable ou déjà fermé.");
  return c.json({ data: { id, status: "CANCELLED" } });
});

/** Estimation créations/modifications pour un dry-run (identifiants seulement). */
importsRoutes.post("/imports/preview", requireAdmin, async (c) => {
  const db = c.get("db");
  const input = await body(c, z.object({ rbqNumbers: z.array(z.string().regex(/^\d{8,12}$/)).max(1000), neqs: z.array(z.string().regex(/^\d{10}$/)).max(1000) }));
  let existingLicenses = 0;
  let existingNeqs = 0;
  for (let i = 0; i < input.rbqNumbers.length; i += 90) {
    const ch = input.rbqNumbers.slice(i, i + 90);
    existingLicenses += (await db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM licenses WHERE rbq_number IN (${ch.map(() => "?").join(",")})`, ...ch))?.n ?? 0;
  }
  for (let i = 0; i < input.neqs.length; i += 90) {
    const ch = input.neqs.slice(i, i + 90);
    existingNeqs += (await db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM external_ids WHERE kind = 'NEQ' AND value_normalized IN (${ch.map(() => "?").join(",")})`, ...ch))?.n ?? 0;
  }
  return c.json({ data: { existingLicenses, existingNeqs, estimatedNewLicenses: input.rbqNumbers.length - existingLicenses } });
});
