/** Journal d'administration : sans secret ni contenu personnel inutile. */
import { nowIso } from "@rwp/shared";
import type { Db } from "../db/index.js";
import { newId } from "../lib/ids.js";

export function auditStmt(db: Db, actorId: string | null, action: string, entityType: string, entityId: string | null, meta: Record<string, unknown> = {}, requestId?: string) {
  return db.prepare(
    "INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, safe_metadata_json, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    newId("log"),
    actorId,
    action,
    entityType,
    entityId,
    JSON.stringify(meta),
    requestId ?? null,
    nowIso(),
  );
}
