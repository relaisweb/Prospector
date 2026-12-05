/**
 * Test de restauration : restaure une sauvegarde dans une base D1 VIERGE et temporaire (en mémoire),
 * puis compare le nombre de lignes de chaque table avec la base locale source. Ne modifie rien.
 *   npm run backup:test                 → dernière sauvegarde de backups/
 *   npm run backup:test -- fichier.sql[.enc]
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { decrypt } from "./crypto.js";

const ROOT = join(import.meta.dirname, "..", "..");
const dir = join(ROOT, "backups");
let file = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!file) {
  const all = existsSync(dir) ? readdirSync(dir).filter((f) => /\.sql(\.enc)?$/.test(f)).sort() : [];
  if (!all.length) throw new Error("Aucune sauvegarde : lancez d'abord « npm run backup ».");
  file = join(dir, all[all.length - 1]!);
}
let sql: Buffer = readFileSync(file);
if (file.endsWith(".enc")) {
  const pass = process.env.BACKUP_PASSPHRASE;
  if (!pass) throw new Error("BACKUP_PASSPHRASE requise pour déchiffrer.");
  sql = decrypt(sql, pass);
}
const manifest = existsSync(`${file}.json`) ? JSON.parse(readFileSync(`${file}.json`, "utf8")) : null;
const sha = createHash("sha256").update(sql).digest("hex");
if (manifest && manifest.sha256Plain !== sha) throw new Error("Empreinte SHA-256 différente du manifeste : sauvegarde altérée.");

const config = join(ROOT, "wrangler.jsonc");
const target = await getPlatformProxy({ configPath: config, persist: false });
const source = await getPlatformProxy({ configPath: config, persist: true });
try {
  const tdb = (target.env as { DB: D1Database }).DB;
  const sdb = (source.env as { DB: D1Database }).DB;
  // L'export D1 contient le schéma et les INSERT ; exécution instruction par instruction.
  const text = sql.toString("utf8");
  const stmts = text
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("--") && !/^PRAGMA/i.test(s) && !/^(BEGIN|COMMIT)/i.test(s));
  for (let i = 0; i < stmts.length; i += 50) await tdb.batch(stmts.slice(i, i + 50).map((s) => tdb.prepare(s)));
  const tables = (await sdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>()).results;
  let ok = true;
  for (const { name } of tables) {
    const a = await sdb.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).first<{ n: number }>();
    const b = await tdb.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).first<{ n: number }>().catch(() => null);
    const same = a?.n === b?.n;
    ok &&= same;
    console.log(`${same ? "OK " : "DIFF"} ${name.padEnd(22)} source=${a?.n} restauré=${b?.n ?? "absent"}`);
  }
  const fk = await tdb.prepare("PRAGMA foreign_key_check").all();
  if (fk.results.length) {
    ok = false;
    console.log(`Violations de clés étrangères : ${fk.results.length}`);
  }
  console.log(ok ? `Restauration vérifiée (${file}).` : "ÉCHEC : écarts entre la source et la restauration (la base a peut-être changé depuis la sauvegarde).");
  process.exitCode = ok ? 0 : 1;
} finally {
  await target.dispose();
  await source.dispose();
}
