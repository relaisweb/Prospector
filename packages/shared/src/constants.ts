/** Énumérations métier partagées entre API, UI, CLI et tests. */

export const API_VERSION = "v1";
export const TIMEZONE = "America/Toronto";

export const WEB_STATUSES = [
  "UNCHECKED",
  "SEARCHING",
  "OFFICIAL_SITE_FOUND",
  "SOCIAL_ONLY",
  "NO_SITE_FOUND",
  "SITE_UNREACHABLE",
  "AMBIGUOUS",
  "ERROR",
] as const;
export type WebStatus = (typeof WEB_STATUSES)[number];

export const CONFIDENCES = ["LOW", "MEDIUM", "HIGH"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const STAGES = [
  "NEW",
  "TO_REVIEW",
  "READY",
  "CONTACTED",
  "INTERESTED",
  "DEMO_PLANNED",
  "DEMO_PRESENTED",
  "QUOTE_SENT",
  "WON",
  "LOST",
  "ON_HOLD",
] as const;
export type Stage = (typeof STAGES)[number];

export const CLOSED_STAGES: readonly Stage[] = ["WON", "LOST"];
/** Étapes à partir desquelles une opportunité a été « contactée » (dénominateur des taux). */
export const CONTACTED_OR_LATER: readonly Stage[] = [
  "CONTACTED",
  "INTERESTED",
  "DEMO_PLANNED",
  "DEMO_PRESENTED",
  "QUOTE_SENT",
  "WON",
];

export const ACTIVITY_TYPES = ["CALL", "MEETING", "EMAIL_MANUAL", "NOTE", "DEMO", "PROPOSAL", "STATUS", "INBOUND"] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export const ACTIVITY_RESULTS = ["NO_ANSWER", "CALLBACK", "INTERESTED", "REFUSED", "EXCLUSION", "DONE"] as const;
export type ActivityResult = (typeof ACTIVITY_RESULTS)[number];

export const TASK_CHANNELS = ["PHONE", "EMAIL", "MEETING", "INTERNAL"] as const;
export type TaskChannel = (typeof TASK_CHANNELS)[number];
export const TASK_STATUSES = ["OPEN", "DONE", "CANCELLED"] as const;
export const TASK_PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;

export const SUPPRESSION_CHANNELS = ["ALL", "PHONE", "EMAIL"] as const;
export type SuppressionChannel = (typeof SUPPRESSION_CHANNELS)[number];

export const PERMISSION_STATUSES = ["UNKNOWN", "VERIFIED", "EXPIRED", "REVOKED"] as const;
export type PermissionStatus = (typeof PERMISSION_STATUSES)[number];
export const PERMISSION_BASES = [
  "EXPRESS_CONSENT",
  "IMPLIED_PUBLISHED",
  "IMPLIED_BUSINESS_RELATIONSHIP",
  "B2B_PHONE_EXEMPTION_REVIEWED",
  "OTHER_DOCUMENTED",
] as const;

export const CHECK_RESULTS = ["PASS", "FAIL", "UNKNOWN", "NOT_APPLICABLE"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export const JOB_KINDS = ["SEARCH", "AUDIT"] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JOB_STATES = ["QUEUED", "RUNNING", "PAUSED", "COMPLETED", "PARTIAL", "FAILED", "CANCELLED"] as const;
export type JobState = (typeof JOB_STATES)[number];
export const JOB_ITEM_STATES = ["PENDING", "RUNNING", "SUCCESS", "RETRYABLE_ERROR", "FINAL_ERROR", "SKIPPED", "CANCELLED"] as const;
export type JobItemState = (typeof JOB_ITEM_STATES)[number];

export const PROPOSAL_STATUSES = ["DRAFT", "SENT", "ACCEPTED", "REFUSED", "EXPIRED"] as const;
export const PAYMENT_MODES = ["VIREMENT", "CARTE", "CHEQUE", "PRELEVEMENT", "AUTRE"] as const;

export const PRIORITY_LETTERS = ["A", "B", "C", "D"] as const;
export type PriorityLetter = (typeof PRIORITY_LETTERS)[number];

export const ROLES = ["ADMIN", "SALES"] as const;
export type Role = (typeof ROLES)[number];

/** Libellés FR pour l'UI. */
export const LABELS = {
  webStatus: {
    UNCHECKED: "Non vérifié",
    SEARCHING: "Recherche en cours",
    OFFICIAL_SITE_FOUND: "Site officiel trouvé",
    SOCIAL_ONLY: "Réseaux sociaux seulement",
    NO_SITE_FOUND: "Aucun site identifié",
    SITE_UNREACHABLE: "Site inaccessible",
    AMBIGUOUS: "Ambigu",
    ERROR: "Erreur",
  } satisfies Record<WebStatus, string>,
  stage: {
    NEW: "Nouveau",
    TO_REVIEW: "À valider",
    READY: "Prêt",
    CONTACTED: "Contacté",
    INTERESTED: "Intéressé",
    DEMO_PLANNED: "Démo planifiée",
    DEMO_PRESENTED: "Démo présentée",
    QUOTE_SENT: "Soumission envoyée",
    WON: "Gagné",
    LOST: "Perdu",
    ON_HOLD: "En attente",
  } satisfies Record<Stage, string>,
  activityType: {
    CALL: "Appel",
    MEETING: "Rendez-vous",
    EMAIL_MANUAL: "Courriel manuel",
    NOTE: "Note",
    DEMO: "Démo",
    PROPOSAL: "Proposition",
    STATUS: "Statut",
    INBOUND: "Communication entrante",
  } satisfies Record<ActivityType, string>,
  activityResult: {
    NO_ANSWER: "Sans réponse",
    CALLBACK: "Rappel",
    INTERESTED: "Intéressé",
    REFUSED: "Refus",
    EXCLUSION: "Exclusion demandée",
    DONE: "Fait",
  } satisfies Record<ActivityResult, string>,
  checkResult: { PASS: "Conforme", FAIL: "Absent constaté", UNKNOWN: "Inconnu", NOT_APPLICABLE: "Sans objet" } satisfies Record<
    CheckResult,
    string
  >,
} as const;
