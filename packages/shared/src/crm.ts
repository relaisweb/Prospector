/** Règles du pipeline CRM (§5). Contrôlées côté serveur ; l'UI les reflète seulement. */
import type { Stage } from "./constants.js";

/** Transitions autorisées. WON/LOST sont terminales sauf réouverture explicite de LOST. */
export const TRANSITIONS: Record<Stage, readonly Stage[]> = {
  NEW: ["TO_REVIEW", "READY", "ON_HOLD", "LOST"],
  TO_REVIEW: ["READY", "NEW", "ON_HOLD", "LOST"],
  READY: ["CONTACTED", "TO_REVIEW", "ON_HOLD", "LOST"],
  CONTACTED: ["INTERESTED", "DEMO_PLANNED", "ON_HOLD", "LOST", "READY"],
  INTERESTED: ["DEMO_PLANNED", "QUOTE_SENT", "ON_HOLD", "LOST"],
  DEMO_PLANNED: ["DEMO_PRESENTED", "INTERESTED", "ON_HOLD", "LOST"],
  DEMO_PRESENTED: ["QUOTE_SENT", "WON", "ON_HOLD", "LOST"],
  QUOTE_SENT: ["WON", "LOST", "ON_HOLD", "DEMO_PRESENTED"],
  ON_HOLD: ["TO_REVIEW", "READY", "CONTACTED", "INTERESTED", "LOST"],
  WON: [],
  LOST: [],
};

/** Étape de réouverture d'un dossier perdu (action explicite uniquement). */
export const REOPEN_STAGE: Stage = "TO_REVIEW";

export interface TransitionRequest {
  from: Stage;
  to: Stage;
  reopen?: boolean;
  lossReason?: string | null;
  won?: {
    offerSnapshot?: unknown;
    oneTimeCents?: number | null;
    paymentMode?: string | null;
    signedAt?: string | null;
  };
}

export type TransitionCheck = { ok: true } | { ok: false; code: string; message: string };

export function checkTransition(r: TransitionRequest): TransitionCheck {
  if (r.from === r.to) return { ok: false, code: "SAME_STAGE", message: "L'opportunité est déjà à cette étape." };
  if (r.from === "LOST") {
    if (r.reopen === true && r.to === REOPEN_STAGE) return { ok: true };
    return { ok: false, code: "REOPEN_REQUIRED", message: "Un dossier perdu ne peut être rouvert que par une action explicite vers « À valider »." };
  }
  if (r.from === "WON") return { ok: false, code: "TERMINAL_STAGE", message: "Une opportunité gagnée est terminale." };
  if (!TRANSITIONS[r.from].includes(r.to)) {
    return { ok: false, code: "INVALID_TRANSITION", message: `Transition ${r.from} → ${r.to} non permise.` };
  }
  if (r.to === "LOST" && !(r.lossReason && r.lossReason.trim().length >= 3)) {
    return { ok: false, code: "LOSS_REASON_REQUIRED", message: "Un motif de perte est requis." };
  }
  if (r.to === "WON") {
    const w = r.won ?? {};
    const missing: string[] = [];
    if (!w.offerSnapshot) missing.push("offre");
    if (w.oneTimeCents == null || w.oneTimeCents < 0) missing.push("montant");
    if (!w.paymentMode) missing.push("mode de paiement");
    if (!w.signedAt) missing.push("date de signature");
    if (missing.length) return { ok: false, code: "WON_FIELDS_REQUIRED", message: `Champs requis pour « Gagné » : ${missing.join(", ")}.` };
  }
  return { ok: true };
}

/** Prochaines relances suggérées (J+3 puis J+7), maximum configurable ; jamais d'envoi. */
export function suggestFollowUps(fromIso: string, alreadyDone: number, max = 2): string[] {
  const offsets = [3, 7];
  const out: string[] = [];
  for (let i = alreadyDone; i < Math.min(max, offsets.length); i++) {
    const d = new Date(fromIso);
    d.setUTCDate(d.getUTCDate() + offsets[i]!);
    out.push(d.toISOString());
  }
  return out;
}
