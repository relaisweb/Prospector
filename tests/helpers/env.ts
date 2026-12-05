/** Environnement d'intégration : D1 local réel (workerd via getPlatformProxy), base vide + migrations. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { createApp } from "../../apps/worker/src/app.js";
import type { Env } from "../../apps/worker/src/env.js";
import type { Deps } from "../../apps/worker/src/types.js";

const ROOT = join(import.meta.dirname, "..", "..");

export function migrationStatements(): string[] {
  const dir = join(ROOT, "migrations");
  const out: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n");
    for (const stmt of sql.split(/;\s*\n/)) if (stmt.trim()) out.push(stmt.trim().replace(/;$/, ""));
  }
  return out;
}

export interface TestCtx {
  env: Env;
  db: D1Database;
  dispose: () => Promise<void>;
  call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any; text: string; headers: Headers }>;
  setDeps: (d: Deps) => void;
}

export const BASE = "http://localhost:8787";

export async function setup(envOverrides: Partial<Env> = {}, deps: Deps = {}): Promise<TestCtx> {
  const proxy = await getPlatformProxy<Env>({ configPath: join(ROOT, "wrangler.jsonc"), persist: false });
  const db = proxy.env.DB;
  const stmts = migrationStatements();
  await db.batch(stmts.map((s) => db.prepare(s)));
  const env = { ...proxy.env, APP_ENV: "development", DEV_AUTH: "true", ...envOverrides } as Env;
  delete (env as Partial<Env>).ASSETS;
  let currentDeps: Deps = { sleep: async () => {}, ...deps };
  const holder = { app: createApp(currentDeps) };
  return {
    env,
    db,
    dispose: () => proxy.dispose(),
    setDeps: (d) => {
      currentDeps = { sleep: async () => {}, ...d };
      holder.app = createApp(currentDeps);
    },
    async call(method, path, body, headers = {}) {
      const init: RequestInit = { method, headers: { Origin: BASE, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers } };
      if (body !== undefined) init.body = JSON.stringify(body);
      const res = await holder.app.fetch(new Request(`${BASE}/api/v1${path}`, init), env);
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* CSV ou texte */
      }
      return { status: res.status, json, text, headers: res.headers };
    },
  };
}

let seq = 0;
export const key = (p = "k") => `${p}-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
