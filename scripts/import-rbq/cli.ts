#!/usr/bin/env node
/**
 * CLI d'import RBQ.
 *   npm run import:rbq -- inspect <fichier.csv>
 *   npm run import:rbq -- dry-run <fichier.csv> --map rbq_number="En-tête" --map legal_name="En-tête" [...]
 *   npm run import:rbq -- apply <fichier.csv> --map ... --snapshot PARTIAL|FULL [--confirm-full] [--source-date AAAA-MM-JJ]
 *        [--license "texte"] [--demo] [--server http://127.0.0.1:8787] [--batch-size 25] [--stop-after N] [--new-run]
 * Authentification production : CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET (jeton de service
 * Cloudflare Access), jamais en argument. Aucun téléchargement automatique : le CSV est fourni localement.
 */
import { buildBatches, DEFAULT_BATCH_SIZE, dryRun, inspectFile, parseMapArgs, suggestMapping, type Mapping } from "./lib.js";
import { FIELD_LABELS, TARGET_FIELDS } from "@rwp/shared";

interface Args {
  cmd: string;
  file: string;
  map: string[];
  flags: Record<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const [cmd = "help", file = "", ...rest] = argv;
  const map: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    const next = rest[i + 1];
    if (name === "map") {
      map.push(next ?? "");
      i++;
    } else if (next !== undefined && !next.startsWith("--")) {
      flags[name] = next;
      i++;
    } else flags[name] = true;
  }
  return { cmd, file, map, flags };
}

function headersFor(server: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Origin: new URL(server).origin };
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    h["CF-Access-Client-Id"] = process.env.CF_ACCESS_CLIENT_ID;
    h["CF-Access-Client-Secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
  }
  return h;
}

async function api(server: string, method: string, path: string, body?: unknown): Promise<any> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${server}/api/v1${path}`, { method, headers: headersFor(server), body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      if (attempt === 4) throw e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      continue;
    }
    const json = (await res.json().catch(() => null)) as any;
    if (res.ok) return json.data;
    if ((res.status >= 500 || res.status === 429) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      continue;
    }
    const err = new Error(`${res.status} ${json?.error?.code ?? ""} ${json?.error?.message ?? ""}`.trim()) as Error & { status: number; body: unknown };
    err.status = res.status;
    err.body = json;
    throw err;
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.cmd === "help" || !a.file) {
    console.log(`Usage : inspect|dry-run|apply <fichier.csv> [options]\nChamps cibles : ${TARGET_FIELDS.map((f) => `${f} (${FIELD_LABELS[f]})`).join(", ")}`);
    return;
  }
  const info = await inspectFile(a.file, { encoding: a.flags.encoding as "utf-8" | undefined, delimiter: a.flags.delimiter as string | undefined });
  const suggestion = suggestMapping(info.headers);
  const mapping: Mapping = a.map.length ? parseMapArgs(a.map) : {};
  const batchSize = Number(a.flags["batch-size"] ?? DEFAULT_BATCH_SIZE);
  if (!(batchSize >= 1 && batchSize <= 200)) throw new Error("--batch-size entre 1 et 200.");

  if (a.cmd === "inspect") {
    console.log(JSON.stringify({ file: { bytes: info.bytes, sha256: info.sha256, encoding: info.encoding, delimiter: info.delimiter }, headers: info.headers, suggestion, note: "Suggestion seulement : confirmer chaque correspondance avec --map." }, null, 2));
    return;
  }
  if (!a.map.length) throw new Error("Correspondance requise : utiliser --map champ=En-tête (voir « inspect »). Un schéma inconnu n'est jamais importé sans mapping.");
  const report = await dryRun(a.file, info, mapping, batchSize);
  const server = typeof a.flags.server === "string" ? a.flags.server : null;
  let estimate: unknown = null;
  if (server) estimate = await api(server, "POST", "/imports/preview", { rbqNumbers: report.rbqNumbers, neqs: report.neqs });
  const { rbqNumbers: _r, neqs: _n, ...printable } = report;
  if (a.cmd === "dry-run") {
    console.log(JSON.stringify({ dryRun: true, ...printable, estimate }, null, 2));
    return;
  }
  if (a.cmd !== "apply") throw new Error(`Commande inconnue : ${a.cmd}`);
  if (!server) throw new Error("--server requis pour apply (ex. http://127.0.0.1:8787).");
  const snapshot = a.flags.snapshot === "FULL" ? "FULL" : a.flags.snapshot === "PARTIAL" ? "PARTIAL" : null;
  if (!snapshot) throw new Error("--snapshot FULL|PARTIAL requis.");
  if (report.validRows === 0) throw new Error("Aucune ligne valide : import refusé.");
  const runSuffix = a.flags["new-run"] ? `:${Date.now()}` : "";
  const created = await api(server, "POST", "/imports", {
    fileName: a.file.split(/[\\/]/).pop(),
    checksum: info.sha256,
    snapshotType: snapshot,
    sourceLicense: typeof a.flags.license === "string" ? a.flags.license : null,
    sourceDate: typeof a.flags["source-date"] === "string" ? a.flags["source-date"] : null,
    mapping,
    expectedRows: report.rows,
    expectedBatches: report.batches,
    isDemo: !!a.flags.demo,
    idempotencyKey: `${info.sha256}:${snapshot}:${batchSize}:${a.flags.demo ? "demo" : "real"}${runSuffix}`.slice(0, 100),
  });
  const imp = await api(server, "GET", `/imports/${created.id}`);
  if (imp.status === "COMPLETED") {
    console.log(JSON.stringify({ importId: created.id, status: "COMPLETED", note: "Ce fichier a déjà été importé (utiliser --new-run pour rejouer l'upsert)." }, null, 2));
    return;
  }
  const stopAfter = a.flags["stop-after"] ? Number(a.flags["stop-after"]) : Infinity;
  let sent = 0;
  for await (const b of buildBatches(a.file, info, mapping, batchSize)) {
    if (b.batchNo <= imp.checkpoint) continue; // reprise depuis le point de contrôle
    if (sent >= stopAfter) {
      console.log(JSON.stringify({ importId: created.id, interrupted: true, lastBatch: b.batchNo - 1, note: "Relancer la même commande pour reprendre." }, null, 2));
      return;
    }
    const r = await api(server, "POST", `/imports/${created.id}/batches`, b);
    sent += 1;
    process.stderr.write(`lot ${b.batchNo + 1}/${report.batches} ${r.replayed ? "(déjà reçu)" : ""}\n`);
  }
  const done = await api(server, "POST", `/imports/${created.id}/complete`, { confirmFullSnapshot: !!a.flags["confirm-full"] });
  const final = await api(server, "GET", `/imports/${created.id}`);
  console.log(JSON.stringify({ importId: created.id, ...done, counters: final.counters, errorCounts: final.errorCounts }, null, 2));
}

main().catch((e: Error & { body?: unknown }) => {
  console.error(`Erreur : ${e.message}`);
  if (e.body) console.error(JSON.stringify(e.body, null, 2));
  process.exit(1);
});
