/**
 * Bibliothèque de l'importeur RBQ (CLI Node). Lecture en flux (jamais le CSV entier en mémoire),
 * détection d'encodage/séparateur, correspondance des champs, lots déterministes et reprenables.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Transform } from "node:stream";
import { parse } from "csv-parse";
import {
  canonicalJson,
  detectDelimiter,
  detectEncoding,
  normalizeRow,
  redact,
  suggestMapping,
  validateMapping,
  type RbqRecord,
  type TargetField,
} from "@rwp/shared";

export const MAX_FILE_BYTES = 200 * 1024 * 1024;
export const DEFAULT_BATCH_SIZE = 25;

export interface FileInfo {
  bytes: number;
  sha256: string;
  encoding: "utf-8" | "windows-1252";
  delimiter: "," | ";" | "\t";
  headers: string[];
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export async function inspectFile(path: string, opts: { encoding?: "utf-8" | "windows-1252"; delimiter?: string } = {}): Promise<FileInfo> {
  const s = await stat(path);
  if (s.size > MAX_FILE_BYTES) throw new Error(`Fichier trop volumineux (${s.size} octets > ${MAX_FILE_BYTES}).`);
  const fh = await open(path, "r");
  const buf = Buffer.alloc(Math.min(65_536, s.size));
  await fh.read(buf, 0, buf.length, 0);
  await fh.close();
  const encoding = opts.encoding ?? detectEncoding(new Uint8Array(buf));
  const text = new TextDecoder(encoding).decode(buf);
  const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
  const delimiter = (opts.delimiter as FileInfo["delimiter"]) ?? detectDelimiter(firstLine);
  let headers: string[] = [];
  for await (const row of rows(path, encoding, delimiter, 1)) {
    headers = row;
    break;
  }
  return { bytes: s.size, sha256: await sha256File(path), encoding, delimiter, headers: headers.map((h) => h.replace(/^\uFEFF/, "").trim()) };
}

function decoderStream(encoding: string): Transform {
  const dec = new TextDecoder(encoding);
  return new Transform({
    transform(chunk: Buffer, _e, cb) {
      cb(null, dec.decode(chunk, { stream: true }));
    },
    flush(cb) {
      cb(null, dec.decode());
    },
  });
}

async function* rows(path: string, encoding: string, delimiter: string, limit = Infinity): AsyncGenerator<string[]> {
  const parser = createReadStream(path)
    .pipe(decoderStream(encoding))
    .pipe(parse({ delimiter, bom: true, relax_column_count: true, skip_empty_lines: true, trim: false, columns: false, to_line: limit === Infinity ? undefined : limit }));
  for await (const r of parser) yield r as string[];
}

export type Mapping = Partial<Record<TargetField, string>>;

export function parseMapArgs(args: string[]): Mapping {
  const m: Mapping = {};
  for (const a of args) {
    const i = a.indexOf("=");
    if (i < 1) throw new Error(`--map attendu sous la forme champ=En-tête : ${a}`);
    m[a.slice(0, i) as TargetField] = a.slice(i + 1);
  }
  return m;
}

export interface Batch {
  batchNo: number;
  checksum: string;
  records: RbqRecord[];
  errors: { rowNumber: number; code: string; detail: string }[];
}

export function batchChecksum(records: RbqRecord[], errors: Batch["errors"]): string {
  return createHash("sha256").update(canonicalJson({ records, errors })).digest("hex");
}

/**
 * Parcourt le fichier et produit des lots déterministes. Doublons de licence dans le fichier :
 * première occurrence conservée, suivantes signalées.
 */
export async function* buildBatches(path: string, info: FileInfo, mapping: Mapping, batchSize = DEFAULT_BATCH_SIZE): AsyncGenerator<Batch> {
  const check = validateMapping(info.headers, mapping);
  if (!check.ok) throw new Error(check.message);
  const seen = new Set<string>();
  let header: string[] | null = null;
  let rowNumber = 0;
  let batchNo = 0;
  let records: RbqRecord[] = [];
  let errors: Batch["errors"] = [];
  const flush = () => {
    const b: Batch = { batchNo, checksum: batchChecksum(records, errors), records, errors };
    batchNo += 1;
    records = [];
    errors = [];
    return b;
  };
  for await (const raw of rows(path, info.encoding, info.delimiter)) {
    rowNumber += 1;
    if (!header) {
      header = raw.map((h) => h.replace(/^\uFEFF/, "").trim());
      continue;
    }
    const obj: Record<string, string> = Object.create(null);
    header.forEach((h, i) => {
      obj[h] = raw[i] ?? "";
    });
    if (raw.length !== header.length) errors.push({ rowNumber, code: "COLUMN_COUNT", detail: `Nombre de colonnes ${raw.length} ≠ ${header.length}.` });
    else {
      const r = normalizeRow(obj, mapping, rowNumber);
      if (!r.ok) errors.push({ rowNumber: r.rowNumber, code: r.code, detail: r.detail });
      else if (seen.has(r.record.rbqNumber)) errors.push({ rowNumber, code: "DUPLICATE_IN_FILE", detail: `Licence répétée dans le fichier (${redact(r.record.rbqNumberSource)}).` });
      else {
        seen.add(r.record.rbqNumber);
        records.push(r.record);
      }
    }
    if (records.length + errors.length >= batchSize) yield flush();
  }
  if (records.length + errors.length > 0) yield flush();
}

export interface DryRunReport {
  file: Omit<FileInfo, "headers"> & { headers: string[] };
  mapping: Mapping;
  rows: number;
  validRows: number;
  errorRows: number;
  errorsByCode: Record<string, number>;
  duplicatesInFile: number;
  withNeq: number;
  batches: number;
  examples: { rowNumber: number; legalName: string; rbq: string; municipality: string | null; categories: number }[];
  errorExamples: { rowNumber: number; code: string; detail: string }[];
  rbqNumbers: string[];
  neqs: string[];
}

export async function dryRun(path: string, info: FileInfo, mapping: Mapping, batchSize = DEFAULT_BATCH_SIZE): Promise<DryRunReport> {
  const rep: DryRunReport = {
    file: info,
    mapping,
    rows: 0,
    validRows: 0,
    errorRows: 0,
    errorsByCode: {},
    duplicatesInFile: 0,
    withNeq: 0,
    batches: 0,
    examples: [],
    errorExamples: [],
    rbqNumbers: [],
    neqs: [],
  };
  for await (const b of buildBatches(path, info, mapping, batchSize)) {
    rep.batches += 1;
    rep.validRows += b.records.length;
    rep.errorRows += b.errors.length;
    for (const r of b.records) {
      if (r.neq) {
        rep.withNeq += 1;
        if (rep.neqs.length < 1000) rep.neqs.push(r.neq);
      }
      if (rep.rbqNumbers.length < 1000) rep.rbqNumbers.push(r.rbqNumber);
      // Exemples expurgés : pas d'identifiant complet.
      if (rep.examples.length < 5) rep.examples.push({ rowNumber: r.rowNumber, legalName: redact(r.legalName), rbq: redact(r.rbqNumber), municipality: r.municipality, categories: r.categories.length });
    }
    for (const e of b.errors) {
      rep.errorsByCode[e.code] = (rep.errorsByCode[e.code] ?? 0) + 1;
      if (e.code === "DUPLICATE_IN_FILE") rep.duplicatesInFile += 1;
      if (rep.errorExamples.length < 10) rep.errorExamples.push(e);
    }
  }
  rep.rows = rep.validRows + rep.errorRows;
  return rep;
}

export { suggestMapping };
