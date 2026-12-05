/** Admissibilité des canaux et de la file « À contacter », évaluée côté serveur à chaque action. */
import { emailEligibility, phoneEligibility, nowIso, type EligibilityInput, type SuppressionChannel, type PermissionStatus } from "@rwp/shared";
import type { Db } from "../db/index.js";
import type { Settings } from "./settings.js";

export async function loadEligibilityInput(db: Db, settings: Settings, companyId: string): Promise<EligibilityInput> {
  const [company, sups, perms, contacts] = await Promise.all([
    db.first<{ verified_at: string | null }>("SELECT verified_at FROM companies WHERE id = ?", companyId),
    db.all<{ channel: SuppressionChannel; active: number }>("SELECT channel, active FROM suppressions WHERE company_id = ? AND active = 1", companyId),
    db.all<{ channel: "PHONE" | "EMAIL"; status: PermissionStatus; expires_at: string | null; reviewed_by: string | null; contact_id: string | null }>(
      "SELECT channel, status, expires_at, reviewed_by, contact_id FROM contact_permissions WHERE company_id = ?",
      companyId,
    ),
    db.all<{ id: string; type: "PHONE" | "EMAIL" | "FORM"; business_verified: number; status: string; value_normalized: string }>(
      "SELECT id, type, business_verified, status, value_normalized FROM contacts WHERE company_id = ?",
      companyId,
    ),
  ]);
  return {
    now: nowIso(),
    suppressions: sups.map((s) => ({ channel: s.channel, active: s.active === 1 })),
    permissions: perms.map((p) => ({ channel: p.channel, status: p.status, expiresAt: p.expires_at, reviewedBy: p.reviewed_by, contactId: p.contact_id })),
    contacts: contacts.map((x) => ({ id: x.id, type: x.type, businessVerified: x.business_verified === 1, status: x.status })),
    sender: settings.sender,
    companyReviewed: !!company?.verified_at,
  };
}

export async function channelEligibility(db: Db, settings: Settings, companyId: string) {
  const input = await loadEligibilityInput(db, settings, companyId);
  return { phone: phoneEligibility(input), email: emailEligibility(input), input };
}

/** Une exclusion globale active bloque toute sollicitation. */
export async function hasGlobalSuppression(db: Db, companyId: string): Promise<boolean> {
  return !!(await db.first("SELECT 1 FROM suppressions WHERE company_id = ? AND channel = 'ALL' AND active = 1 LIMIT 1", companyId));
}

export interface QueueReason {
  companyId: string;
  eligible: boolean;
  reasons: string[];
}

/**
 * Conditions §4.2 pour « À contacter » : vérifié humainement, licence non douteuse, besoin web
 * documenté (score non provisoire), canal autorisé, pas d'exclusion, pas de doublon actif en revue,
 * pas déjà client/perdu sans réouverture.
 */
export async function queueEligibility(db: Db, settings: Settings, companyId: string): Promise<QueueReason> {
  const c = await db.first<{ verified_at: string | null; license_doubtful: number; score_provisional: number; deleted_at: string | null }>(
    "SELECT verified_at, license_doubtful, score_provisional, deleted_at FROM companies WHERE id = ?",
    companyId,
  );
  const reasons: string[] = [];
  if (!c || c.deleted_at) return { companyId, eligible: false, reasons: ["Entreprise introuvable"] };
  if (!c.verified_at) reasons.push("Prospect non vérifié humainement");
  if (c.license_doubtful) reasons.push("Licence signalée douteuse");
  if (c.score_provisional) reasons.push("Score provisoire : besoin web non documenté");
  const [review, opp, el] = await Promise.all([
    db.first("SELECT 1 FROM review_items WHERE company_id = ? AND status = 'OPEN' AND kind IN ('ID_CONFLICT','HOMONYM','MANUAL_DUPLICATE') LIMIT 1", companyId),
    db.first<{ stage: string }>("SELECT stage FROM opportunities WHERE company_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1", companyId),
    channelEligibility(db, settings, companyId),
  ]);
  if (review) reasons.push("Doublon ou conflit d'identité en revue");
  if (opp && (opp.stage === "WON" || opp.stage === "LOST")) reasons.push(opp.stage === "WON" ? "Déjà client" : "Dossier perdu (réouverture explicite requise)");
  if (opp && !["NEW", "TO_REVIEW", "READY"].includes(opp.stage) && opp.stage !== "WON" && opp.stage !== "LOST") reasons.push("Déjà en cours dans le pipeline");
  if (el.input.suppressions.some((s) => s.channel === "ALL")) reasons.push("Exclusion globale");
  if (!el.phone.allowed && !el.email.allowed) reasons.push("Aucun canal autorisé");
  return { companyId, eligible: reasons.length === 0, reasons };
}
