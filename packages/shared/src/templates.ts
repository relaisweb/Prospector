/**
 * Modèles déterministes (mode sans IA). Aucun envoi : textes à copier par une personne.
 * N'affirme jamais l'absence d'un site non confirmée ; formule les inconnus en questions.
 */
import type { WebStatus } from "./constants.js";

export interface TemplateFacts {
  companyName: string;
  municipality?: string | null;
  webStatus: WebStatus;
  webStatusValidated: boolean;
  /** Observations vérifiées (FAIL constatés), avec identifiant pour traçabilité. */
  verifiedFindings: { observationId: string; label: string }[];
  senderName?: string | null;
}

export interface CallScript {
  opening: string;
  observation: string;
  observationRefs: string[];
  question: string;
  offer: string;
  full: string;
}

export function observationSentence(f: TemplateFacts): { text: string; refs: string[] } {
  if (f.webStatus === "NO_SITE_FOUND") {
    return { text: "Je n'ai pas trouvé votre site, est-ce que vous en avez un ?", refs: [] };
  }
  if (f.webStatus === "SOCIAL_ONLY" && f.webStatusValidated) {
    return { text: "J'ai vu votre page sur les réseaux sociaux, mais je n'ai pas trouvé de site web ; est-ce que vous en avez un ?", refs: [] };
  }
  if (f.webStatus === "OFFICIAL_SITE_FOUND" && f.verifiedFindings.length > 0) {
    const top = f.verifiedFindings.slice(0, 2);
    return { text: `En regardant votre site, j'ai remarqué : ${top.map((t) => t.label.toLowerCase()).join(" ; ")}.`, refs: top.map((t) => t.observationId) };
  }
  return { text: "Comment vos clients vous trouvent-ils en ligne aujourd'hui ?", refs: [] };
}

export function buildCallScript(f: TemplateFacts): CallScript {
  const opening = `Bonjour, je représente Relais Web${f.senderName ? ` (${f.senderName})` : ""}. Nous créons des sites pour les entrepreneurs en construction.`;
  const obs = observationSentence(f);
  const question = "Est-ce que la création ou l'amélioration de votre site vous intéresse ?";
  const offer = "Nous pouvons préparer une maquette privée sans engagement.";
  return { opening, observation: obs.text, observationRefs: obs.refs, question, offer, full: [opening, obs.text, question, offer].join(" ") };
}

export interface EmailDraftInput extends TemplateFacts {
  senderBusinessName: string;
  senderPostalAddress: string;
  senderContact: string;
  unsubscribeText: string;
}

/** Brouillon de courriel (jamais envoyé par l'application). Pas de pixel, pas de faux lien. */
export function buildEmailDraft(i: EmailDraftInput): { subject: string; body: string; observationRefs: string[] } {
  const obs = observationSentence(i);
  const body = [
    "Bonjour,",
    "",
    `Je communique avec ${i.companyName} au nom de ${i.senderBusinessName}. Nous créons des sites web pour les entrepreneurs en construction du Québec.`,
    "",
    obs.text,
    "",
    "Si le sujet vous intéresse, nous pouvons préparer une maquette privée, sans engagement.",
    "",
    "Cordialement,",
    i.senderBusinessName,
    i.senderPostalAddress,
    i.senderContact,
    "",
    i.unsubscribeText,
  ].join("\n");
  return { subject: `Site web — ${i.companyName}`, body, observationRefs: obs.refs };
}
