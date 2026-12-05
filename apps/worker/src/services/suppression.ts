/**
 * Exclusions (§5, §10) : effet immédiat, annulation des tâches concernées, et hachage HMAC
 * des identifiants externes pour empêcher la « résurrection » lors d'un réimport.
 */
import { nowIso, type SuppressionChannel } from "@rwp/shared";
import type { Db } from "../db/index.js";
import type { Env } from "../env.js";
import { newId } from "../lib/ids.js";
import { hmacHex } from "../security/hmac.js";
import { auditStmt } from "./audit-log.js";

export const externalIdHashInput = (kind: string, value: string) => `ext:${kind}:${value}`;
export const contactHashInput = (type: string, value: string) => `contact:${type}:${value}`;

const TASK_CHANNELS_FOR: Record<SuppressionChannel, string[]> = {
  ALL: ["PHONE", "EMAIL", "MEETING", "INTERNAL"],
  PHONE: ["PHONE"],
  EMAIL: ["EMAIL"],
};

export async function applySuppression(
  db: Db,
  env: Env,
  args: { companyId: string; channel: SuppressionChannel; reason: string; actorId: string | null; value?: { type: "PHONE" | "EMAIL"; normalized: string } | null; requestId?: string },
): Promise<{ suppressionId: string; cancelledTasks: number }> {
  // Production sans secret d'exclusion : action refusée avant toute écriture (§9).
  await hmacHex(env, "probe");
  const ts = nowIso();
  const ids = await db.all<{ kind: string; value_normalized: string }>("SELECT kind, value_normalized FROM external_ids WHERE company_id = ?", args.companyId);
  const stmts: D1PreparedStatement[] = [];
  const suppressionId = newId("sup");
  const valueHash = args.value ? await hmacHex(env, contactHashInput(args.value.type, args.value.normalized)) : null;
  stmts.push(
    db.prepare(
      "INSERT INTO suppressions (id, company_id, channel, normalized_value_hash, external_id_hash, reason, created_at, actor_id, active) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1)",
      suppressionId,
      args.companyId,
      args.channel,
      valueHash,
      args.reason,
      ts,
      args.actorId,
    ),
  );
  // Une ligne par identifiant externe haché : un réimport ne réactive jamais l'entreprise.
  for (const x of ids) {
    stmts.push(
      db.prepare(
        "INSERT INTO suppressions (id, company_id, channel, normalized_value_hash, external_id_hash, reason, created_at, actor_id, active) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 1)",
        newId("sup"),
        args.companyId,
        args.channel,
        await hmacHex(env, externalIdHashInput(x.kind, x.value_normalized)),
        args.reason,
        ts,
        args.actorId,
      ),
    );
  }
  const channels = TASK_CHANNELS_FOR[args.channel];
  const placeholders = channels.map(() => "?").join(",");
  stmts.push(
    db.prepare(
      `UPDATE tasks SET status = 'CANCELLED', cancel_reason = 'Exclusion', updated_at = ?, version = version + 1 WHERE company_id = ? AND status = 'OPEN' AND channel IN (${placeholders})`,
      ts,
      args.companyId,
      ...channels,
    ),
  );
  const permChannels = args.channel === "ALL" ? ["PHONE", "EMAIL"] : [args.channel];
  stmts.push(
    db.prepare(
      `UPDATE contact_permissions SET status = 'REVOKED', updated_at = ? WHERE company_id = ? AND channel IN (${permChannels.map(() => "?").join(",")}) AND status != 'REVOKED'`,
      ts,
      args.companyId,
      ...permChannels,
    ),
  );
  stmts.push(
    db.prepare(
      "INSERT INTO activities (id, company_id, opportunity_id, actor_id, type, direction, result, note, occurred_at, created_at) VALUES (?, ?, NULL, ?, 'STATUS', 'INTERNAL', 'EXCLUSION', ?, ?, ?)",
      newId("act"),
      args.companyId,
      args.actorId,
      `Exclusion ${args.channel} : ${args.reason}`.slice(0, 2000),
      ts,
      ts,
    ),
  );
  stmts.push(auditStmt(db, args.actorId, "suppression.create", "company", args.companyId, { channel: args.channel }, args.requestId));
  const res = await db.batch(stmts);
  const cancelled = res[ids.length + 1]?.meta.changes ?? 0;
  return { suppressionId, cancelledTasks: cancelled };
}

/** Vérifie si des identifiants externes (hachés) figurent sur la liste d'exclusion. */
export async function suppressedChannelsForExternalIds(db: Db, env: Env, ids: { kind: string; value: string }[]): Promise<SuppressionChannel[]> {
  if (ids.length === 0) return [];
  const hashes = await Promise.all(ids.map((x) => hmacHex(env, externalIdHashInput(x.kind, x.value))));
  const rows = await db.all<{ channel: SuppressionChannel }>(
    `SELECT DISTINCT channel FROM suppressions WHERE active = 1 AND external_id_hash IN (${hashes.map(() => "?").join(",")})`,
    ...hashes,
  );
  return rows.map((r) => r.channel);
}

export async function isContactValueSuppressed(db: Db, env: Env, type: "PHONE" | "EMAIL", normalized: string): Promise<boolean> {
  const h = await hmacHex(env, contactHashInput(type, normalized));
  return !!(await db.first("SELECT 1 FROM suppressions WHERE active = 1 AND normalized_value_hash = ? AND channel IN ('ALL', ?) LIMIT 1", h, type));
}
