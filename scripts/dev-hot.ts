/** Développement avec rechargement à chaud : API wrangler (8787) + Vite (5173, proxy /api). */
import { spawn } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const procs = [
  spawn("npx", ["wrangler", "dev", "--local", "--ip", "127.0.0.1", "--port", "8787"], { cwd: ROOT, stdio: "inherit" }),
  spawn("npm", ["run", "dev", "-w", "apps/web"], { cwd: ROOT, stdio: "inherit" }),
];
const stop = () => procs.forEach((p) => p.kill("SIGTERM"));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
procs.forEach((p) => p.on("exit", (code) => code && stop()));
console.log("Interface : http://localhost:5173 · API : http://127.0.0.1:8787");
