/** Application Hono : /api/v1/* (authentifié) puis fallback SPA via ASSETS. */
import { Hono } from "hono";
import { API_VERSION } from "@rwp/shared";
import { Db } from "./db/index.js";
import { isProduction } from "./env.js";
import { ApiError } from "./lib/errors.js";
import { ulid } from "./lib/ids.js";
import { authMiddleware } from "./security/auth.js";
import { csrfMiddleware, securityHeaders } from "./security/headers.js";
import type { AppBindings, Deps } from "./types.js";
import { companiesRoutes } from "./routes/companies.js";
import { crmRoutes } from "./routes/crm.js";
import { offersRoutes } from "./routes/offers.js";
import { importsRoutes } from "./routes/imports.js";
import { jobsRoutes } from "./routes/jobs.js";
import { reportsRoutes } from "./routes/reports.js";
import { adminRoutes } from "./routes/admin.js";

export function createApp(deps: Deps = {}) {
  const app = new Hono<AppBindings>();

  app.use("*", async (c, next) => {
    c.set("requestId", ulid());
    c.set("deps", deps);
    c.set("db", new Db(c.env.DB));
    await next();
    securityHeaders(c.res.headers, isProduction(c.env));
    if (c.req.path.startsWith("/api/")) c.res.headers.set("Cache-Control", "no-store");
  });

  app.onError((err, c) => {
    const requestId = c.get("requestId") ?? "unknown";
    if (err instanceof ApiError) {
      return c.json({ error: { code: err.code, message: err.message, requestId, ...(err.details !== undefined ? { details: err.details } : {}) } }, err.status as 400);
    }
    const msg = String((err as Error)?.message ?? "");
    if (/UNIQUE constraint failed/i.test(msg)) {
      return c.json({ error: { code: "CONFLICT", message: "Conflit : la ressource existe déjà ou a été modifiée en parallèle.", requestId } }, 409);
    }
    // Journalisation sans secret ni donnée personnelle : code + message technique tronqué.
    console.error(JSON.stringify({ level: "error", requestId, path: c.req.path, message: msg.slice(0, 300) }));
    return c.json({ error: { code: "INTERNAL_ERROR", message: "Erreur interne.", requestId } }, 500);
  });

  const api = new Hono<AppBindings>();
  api.use("*", csrfMiddleware);
  api.use("*", authMiddleware);
  api.get("/me", (c) => {
    const u = c.get("user");
    return c.json({ data: { id: u.id, email: u.email, role: u.role, devMode: u.dev, appEnv: c.env.APP_ENV ?? "production", apiVersion: API_VERSION } });
  });
  api.route("/", companiesRoutes);
  api.route("/", crmRoutes);
  api.route("/", offersRoutes);
  api.route("/", importsRoutes);
  api.route("/", jobsRoutes);
  api.route("/", reportsRoutes);
  api.route("/", adminRoutes);
  api.all("*", () => {
    throw new ApiError(404, "NOT_FOUND", "Route inconnue.");
  });

  app.route(`/api/${API_VERSION}`, api);
  app.all("/api/*", (c) => c.json({ error: { code: "NOT_FOUND", message: "Version d'API inconnue.", requestId: c.get("requestId") } }, 404));

  app.all("*", async (c) => {
    if (!c.env.ASSETS) return c.text("Interface non construite : exécuter npm run build:web.", 404);
    // Réponse recopiée : les entêtes de sécurité (CSP, etc.) s'appliquent aussi à l'interface.
    const res = await c.env.ASSETS.fetch(c.req.raw);
    return new Response(res.body, res);
  });
  return app;
}
