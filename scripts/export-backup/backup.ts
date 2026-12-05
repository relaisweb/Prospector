/**
 * Sauvegarde D1 : export SQL (wrangler d1 export), empreinte SHA-256, chiffrement si BACKUP_PASSPHRASE.
 *   npm run backup                 → base locale (wrangler dev)
 *   npm run backup -- --remote     → base distante (nécessite wrangler login ; action d'administrateur)
 * Les sauvegardes vont dans backups/ (ignoré par git). Ne jamais les commiter.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encrypt } from "./crypto.js";

const ROOT = join(import.meta.dirname, "..", "..");
const remote = process.argv.includes("--remote");
const dir = join(ROOT, "backups");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const sqlPath = join(dir, `d1-${remote ? "remote" : "local"}-${stamp}.sql`);
execFileSync("npx", ["wrangler", "d1", "export", "DB", remote ? "--remote" : "--local", "--output", sqlPath], { cwd: ROOT, stdio: "inherit" });
const plain = readFileSync(sqlPath);
const sha256 = createHash("sha256").update(plain).digest("hex");
const pass = process.env.BACKUP_PASSPHRASE;
let out = sqlPath;
if (pass) {
  if (pass.length < 16) throw new Error("BACKUP_PASSPHRASE trop courte (16 caractères minimum).");
  out = `${sqlPath}.enc`;
  writeFileSync(out, encrypt(plain, pass), { mode: 0o600 });
  rmSync(sqlPath);
} else {
  console.warn("AVERTISSEMENT : BACKUP_PASSPHRASE absente, sauvegarde NON chiffrée (acceptable seulement en local avec des données démo).");
}
writeFileSync(`${out}.json`, JSON.stringify({ file: out.split("/").pop(), source: remote ? "remote" : "local", createdAt: new Date().toISOString(), sha256Plain: sha256, encrypted: !!pass, bytes: plain.length }, null, 2));
console.log(`Sauvegarde : ${out}\nSHA-256 (SQL clair) : ${sha256}`);
