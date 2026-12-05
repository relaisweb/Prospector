/** Point d'entrée Worker : HTTP (SPA + API), consommateur de file, cron facultatif. */
import { createApp } from "./app.js";
import { Db } from "./db/index.js";
import type { Env } from "./env.js";
import { processJob } from "./jobs/engine.js";
import { reconcileStaleReservations } from "./jobs/budget.js";

const app = createApp();

export default {
  fetch: app.fetch,

  /** File ENRICH_QUEUE (at-least-once) : acquittement après écriture durable. */
  async queue(batch: MessageBatch<{ jobId: string }>, env: Env): Promise<void> {
    const db = new Db(env.DB);
    for (const msg of batch.messages) {
      try {
        const r = await processJob(db, env, {}, msg.body.jobId, 5);
        if (r.state === "RUNNING" || r.state === "QUEUED") await env.ENRICH_QUEUE?.send({ jobId: msg.body.jobId }, { delaySeconds: 5 });
        msg.ack();
      } catch {
        msg.retry({ delaySeconds: 30 });
      }
    }
  },

  /** Cron facultatif (désactivé par défaut) : réconciliation seulement, jamais d'enrichissement de masse. */
  async scheduled(_c: ScheduledController, env: Env): Promise<void> {
    const db = new Db(env.DB);
    await reconcileStaleReservations(db);
    await db.run("UPDATE contact_permissions SET status = 'EXPIRED', updated_at = ? WHERE status = 'VERIFIED' AND expires_at IS NOT NULL AND expires_at <= ?", new Date().toISOString(), new Date().toISOString());
  },
} satisfies ExportedHandler<Env, { jobId: string }>;
