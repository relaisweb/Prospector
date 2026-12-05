import { buildBatches, dryRun, inspectFile } from "../../scripts/import-rbq/lib.js";
import { FIXTURE_MAPPING } from "../../scripts/import-rbq/make-fixture.js";
import { key, type TestCtx } from "./env.js";

export async function startImport(t: TestCtx, path: string, opts: { snapshot?: "FULL" | "PARTIAL"; demo?: boolean; batchSize?: number; idem?: string } = {}) {
  const info = await inspectFile(path);
  const report = await dryRun(path, info, FIXTURE_MAPPING, opts.batchSize ?? 25);
  const r = await t.call("POST", "/imports", {
    fileName: "fixture.csv",
    checksum: info.sha256,
    snapshotType: opts.snapshot ?? "PARTIAL",
    sourceDate: "2026-11-30",
    mapping: FIXTURE_MAPPING,
    expectedRows: report.rows,
    expectedBatches: report.batches,
    isDemo: opts.demo ?? true,
    idempotencyKey: opts.idem ?? key("imp"),
  });
  if (r.status >= 300) throw new Error(JSON.stringify(r.json));
  return { id: r.json.data.id as string, info, report };
}

export async function sendBatches(t: TestCtx, path: string, importId: string, opts: { from?: number; max?: number; batchSize?: number } = {}) {
  const info = await inspectFile(path);
  let sent = 0;
  const results: any[] = [];
  for await (const b of buildBatches(path, info, FIXTURE_MAPPING, opts.batchSize ?? 25)) {
    if (b.batchNo < (opts.from ?? 0)) continue;
    if (opts.max !== undefined && sent >= opts.max) break;
    const r = await t.call("POST", `/imports/${importId}/batches`, b);
    if (r.status !== 200) throw new Error(`batch ${b.batchNo}: ${JSON.stringify(r.json)}`);
    results.push(r.json.data);
    sent += 1;
  }
  return results;
}

export async function fullImport(t: TestCtx, path: string, opts: { snapshot?: "FULL" | "PARTIAL"; demo?: boolean; confirmFull?: boolean } = {}) {
  const { id } = await startImport(t, path, opts);
  await sendBatches(t, path, id);
  const c = await t.call("POST", `/imports/${id}/complete`, { confirmFullSnapshot: opts.confirmFull ?? false });
  if (c.status !== 200) throw new Error(JSON.stringify(c.json));
  const d = await t.call("GET", `/imports/${id}`);
  return d.json.data;
}
