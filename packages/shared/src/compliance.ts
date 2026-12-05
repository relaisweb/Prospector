/**
 * Admissibilité des canaux de prospection (§10). Pure et testable ; le serveur
 * l'évalue à chaque action. Ce n'est pas un avis juridique et aucune IA ne décide.
 */
import type { PermissionStatus, SuppressionChannel } from "./constants.js";

export interface PermissionRecord {
  channel: "PHONE" | "EMAIL";
  status: PermissionStatus;
  expiresAt?: string | null;
  reviewedBy?: string | null;
  contactId?: string | null;
}

export interface SenderIdentity {
  businessName?: string | null;
  postalAddress?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  unsubscribeText?: string | null;
}

export interface EligibilityInput {
  now: string;
  suppressions: { channel: SuppressionChannel; active: boolean }[];
  permissions: PermissionRecord[];
  contacts: { id: string; type: "PHONE" | "EMAIL" | "FORM"; businessVerified: boolean; status: string }[];
  sender: SenderIdentity;
  companyReviewed: boolean;
}

export interface Eligibility {
  allowed: boolean;
  reasons: string[];
}

export function effectivePermissionStatus(p: PermissionRecord, now: string): PermissionStatus {
  if (p.status === "VERIFIED" && p.expiresAt && p.expiresAt <= now) return "EXPIRED";
  return p.status;
}

export function isSuppressed(sups: EligibilityInput["suppressions"], channel: "PHONE" | "EMAIL"): boolean {
  return sups.some((s) => s.active && (s.channel === "ALL" || s.channel === channel));
}

/** Courriel de prospection (brouillon exportable) : base documentée, revue humaine, identification. */
export function emailEligibility(i: EligibilityInput): Eligibility {
  const reasons: string[] = [];
  if (isSuppressed(i.suppressions, "EMAIL")) reasons.push("Exclusion active (courriel ou globale).");
  const emailContacts = i.contacts.filter((c) => c.type === "EMAIL" && c.status === "ACTIVE" && c.businessVerified);
  if (emailContacts.length === 0) reasons.push("Aucun courriel professionnel générique vérifié.");
  const perms = i.permissions.filter((p) => p.channel === "EMAIL");
  const valid = perms.filter(
    (p) =>
      effectivePermissionStatus(p, i.now) === "VERIFIED" &&
      !!p.reviewedBy &&
      (!p.contactId || emailContacts.some((c) => c.id === p.contactId)),
  );
  if (perms.some((p) => p.status === "REVOKED")) reasons.push("Consentement retiré.");
  if (valid.length === 0) {
    if (perms.some((p) => effectivePermissionStatus(p, i.now) === "EXPIRED")) reasons.push("Consentement expiré.");
    reasons.push("Aucune base de consentement LCAP vérifiée et revue par une personne.");
  }
  const s = i.sender;
  if (!s.businessName || !s.postalAddress || !(s.contactEmail || s.contactPhone) || !s.unsubscribeText) {
    reasons.push("Coordonnées d'identification de l'expéditeur ou texte de désabonnement non configurés.");
  }
  if (!i.companyReviewed) reasons.push("Prospect non vérifié humainement.");
  return { allowed: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/** Appel professionnel : téléphone d'entreprise vérifié, aucune exclusion, revue humaine. */
export function phoneEligibility(i: EligibilityInput): Eligibility {
  const reasons: string[] = [];
  if (isSuppressed(i.suppressions, "PHONE")) reasons.push("Exclusion active (téléphone ou globale).");
  if (!i.contacts.some((c) => c.type === "PHONE" && c.status === "ACTIVE" && c.businessVerified)) {
    reasons.push("Aucun téléphone professionnel vérifié (en cas de doute, revue requise).");
  }
  if (i.permissions.some((p) => p.channel === "PHONE" && p.status === "REVOKED")) reasons.push("Demande de ne plus appeler.");
  if (!i.companyReviewed) reasons.push("Prospect non vérifié humainement.");
  return { allowed: reasons.length === 0, reasons };
}
