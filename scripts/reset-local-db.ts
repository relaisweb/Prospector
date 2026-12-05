/** Réinitialise la base D1 LOCALE (jamais la distante) puis réapplique les migrations. Exige --yes. */
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
if (!process.argv.includes("--yes")) {
  console.log("Supprime toutes les données locales (.wrangler/state/v3/d1). Relancez avec : npm run db:reset:local -- --yes");
  process.exit(1);
}
rmSync(join(ROOT, ".wrangler", "state", "v3", "d1"), { recursive: true, force: true });
execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local"], { cwd: ROOT, stdio: "inherit" });
console.log("Base locale réinitialisée. Données démo : npm run seed");
