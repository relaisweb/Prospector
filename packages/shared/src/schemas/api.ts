/** Schémas Zod des entrées API (§8). Partagés UI/Worker. */
import { z } from "zod";
import {
  ACTIVITY_RESULTS,
  ACTIVITY_TYPES,
  CONFIDENCES,
  JOB_KINDS,
  PAYMENT_MODES,
  PERMISSION_BASES,
  PERMISSION_STATUSES,
  PROPOSAL_STATUSES,
  STAGES,
  SUPPRESSION_CHANNELS,
  TASK_CHANNELS,
  TASK_PRIORITIES,
  WEB_STATUSES,
} from "../constants.js";
import { TARGET_FIELDS } from "../rbq.js";

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional().nullable();
const isoDateTime = z.string().datetime({ offset: true });
const cents = z.number().int().min(0).max(100_000_000);
const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_\-]+$/);

export const PaginationQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const CompanyListQuery = PaginationQuery.extend({
  q: z.string().trim().max(100).optional(),
  municipality: z.string().trim().max(120).optional(),
  region: z.string().trim().max(120).optional(),
  trade: z.string().trim().max(60).optional(),
  origin: z.enum(["IMPORT", "MANUAL", "DEMO"]).optional(),
  webStatus: z.enum(WEB_STATUSES).optional(),
  priority: z.enum(["A", "B", "C", "D"]).optional(),
  confidence: z.enum(CONFIDENCES).optional(),
  stage: z.enum(STAGES).optional(),
  excluded: z.enum(["yes", "no"]).optional(),
  review: z.enum(["yes", "no"]).optional(),
  sort: z.enum(["score", "created", "name"]).default("score"),
  scope: z.enum(["all", "real", "demo"]).default("all"),
});

export const CompanyCreate = z.object({
  legalName: text(300),
  tradeName: optText(300),
  municipality: optText(120),
  region: optText(120),
  postalCode: optText(10),
  primaryTrade: optText(60),
  neq: optText(20),
  rbqNumber: optText(20),
  website: optText(500),
  notes: optText(5000),
  /** Confirme la création malgré un doublon potentiel signalé. */
  confirmPossibleDuplicate: z.boolean().optional(),
});

export const CompanyPatch = z.object({
  version: z.number().int().min(1),
  reason: text(500),
  tradeName: optText(300),
  municipality: optText(120),
  region: optText(120),
  primaryTrade: optText(60),
  notes: optText(5000),
  residentialConfirmed: z.boolean().nullable().optional(),
  recentProjectConfirmed: z.boolean().nullable().optional(),
  recentActivityConfirmed: z.boolean().nullable().optional(),
  majorDefectConfirmed: z.boolean().nullable().optional(),
  licenseDoubtful: z.boolean().optional(),
  /** Validation humaine du prospect (vérifié). */
  verified: z.boolean().optional(),
  /** Validation humaine du statut web (ex. confirmer NO_SITE_FOUND après recherche). */
  webStatus: z.enum(WEB_STATUSES).optional(),
  webStatusValidated: z.boolean().optional(),
  webConfidence: z.enum(CONFIDENCES).optional(),
  webConfidenceReason: optText(500),
});

export const ObservationCreate = z.object({
  type: z.enum(["MANUAL_NOTE", "RECENT_PROJECT", "RECENT_ACTIVITY", "RESIDENTIAL_CLIENTELE", "MAJOR_SITE_DEFECT", "SEARCH_PERFORMED", "SOCIAL_PRESENCE"]),
  value: text(1000),
  evidenceUrl: optText(1000),
  confidence: z.enum(CONFIDENCES),
  verified: z.boolean().default(false),
});

export const DomainProposal = z.object({
  url: text(500),
  kind: z.enum(["WEBSITE", "SOCIAL"]).default("WEBSITE"),
  evidenceNote: text(1000),
  evidenceUrl: optText(1000),
  signals: z.object({
    nameMatch: z.boolean().nullable().optional(),
    locationMatch: z.boolean().nullable().optional(),
    identifierMatch: z.boolean().nullable().optional(),
    phoneMatch: z.boolean().nullable().optional(),
    tradeMatch: z.boolean().nullable().optional(),
    criticalConflict: z.boolean().nullable().optional(),
  }),
  /** VALIDATE = l'administrateur valide le domaine officiel ; PROPOSE = candidat à revoir. */
  action: z.enum(["PROPOSE", "VALIDATE", "REJECT"]).default("PROPOSE"),
  domainId: id.optional(),
});

export const ContactCreate = z.object({
  type: z.enum(["PHONE", "EMAIL", "FORM"]),
  value: text(320),
  label: optText(100),
  businessVerified: z.boolean(),
  evidenceUrl: optText(1000),
});

export const PermissionCreate = z.object({
  contactId: id.optional().nullable(),
  channel: z.enum(["PHONE", "EMAIL"]),
  basis: z.enum(PERMISSION_BASES),
  evidenceRef: text(1000),
  status: z.enum(PERMISSION_STATUSES),
  obtainedAt: isoDateTime.optional().nullable(),
  expiresAt: isoDateTime.optional().nullable(),
  conditions: z.record(z.string(), z.string().max(500)).optional(),
});

export const SuppressionCreate = z.object({
  channel: z.enum(SUPPRESSION_CHANNELS),
  reason: text(500),
  /** Valeur optionnelle (téléphone / courriel) hachée HMAC pour bloquer d'autres fiches. */
  value: optText(320),
});

export const DraftRequest = z.object({ channel: z.enum(["PHONE", "EMAIL"]) });

export const ActivityCreate = z.object({
  companyId: id,
  opportunityId: id.optional().nullable(),
  type: z.enum(ACTIVITY_TYPES),
  direction: z.enum(["OUTBOUND", "INBOUND", "INTERNAL"]).default("OUTBOUND"),
  result: z.enum(ACTIVITY_RESULTS).optional().nullable(),
  note: optText(2000),
  occurredAt: isoDateTime.optional(),
  /** Créer la prochaine action (tâche) en même temps. */
  nextTask: z.object({ title: text(200), dueAt: isoDateTime, channel: z.enum(TASK_CHANNELS) }).optional(),
});

export const TaskCreate = z.object({
  companyId: id.optional().nullable(),
  opportunityId: id.optional().nullable(),
  title: text(200),
  channel: z.enum(TASK_CHANNELS),
  dueAt: isoDateTime,
  priority: z.enum(TASK_PRIORITIES).default("NORMAL"),
  reminderAt: isoDateTime.optional().nullable(),
});

export const TaskPatch = z.object({
  version: z.number().int().min(1),
  action: z.enum(["COMPLETE", "POSTPONE", "CANCEL", "REOPEN"]),
  dueAt: isoDateTime.optional(),
  reason: optText(500),
});

export const TaskListQuery = PaginationQuery.extend({
  status: z.enum(["OPEN", "DONE", "CANCELLED"]).optional(),
  due: z.enum(["overdue", "today", "week", "all"]).default("all"),
  companyId: id.optional(),
});

export const OpportunityCreate = z.object({ companyId: id, note: optText(1000) });

export const OpportunityPatch = z.object({
  version: z.number().int().min(1),
  stage: z.enum(STAGES).optional(),
  reopen: z.boolean().optional(),
  note: optText(1000),
  lossReason: optText(500),
  offerId: id.optional(),
  oneTimeCents: cents.optional(),
  monthlyCents: cents.optional(),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  signedAt: isoDateTime.optional(),
  subscriptionStart: isoDateTime.optional().nullable(),
  subscriptionEnd: isoDateTime.optional().nullable(),
  demoUrl: optText(500),
  brief: optText(5000),
});

export const OfferCreate = z.object({
  code: z.string().trim().min(2).max(30).regex(/^[A-Z0-9_]+$/),
  name: text(100),
  description: optText(2000),
  oneTimeCents: cents,
  setupFeeCents: cents.optional().nullable(),
  monthlyCents: cents,
  active: z.boolean().default(true),
});
export const OfferPatch = OfferCreate.partial().extend({ version: z.number().int().min(1) });

export const ProposalCreate = z.object({
  opportunityId: id,
  offerId: id,
  oneTimeCents: cents.optional(),
  monthlyCents: cents.optional(),
  discountCents: cents.default(0),
  durationMonths: z.number().int().min(1).max(120).optional().nullable(),
  status: z.enum(["DRAFT", "SENT"]).default("DRAFT"),
  sentAt: isoDateTime.optional().nullable(),
  expiresAt: isoDateTime.optional().nullable(),
  demoUrl: optText(500),
  notes: optText(2000),
  idempotencyKey: z.string().min(8).max(100),
});
export const ProposalPatch = z.object({
  version: z.number().int().min(1),
  status: z.enum(PROPOSAL_STATUSES).optional(),
  sentAt: isoDateTime.optional().nullable(),
  expiresAt: isoDateTime.optional().nullable(),
  notes: optText(2000),
});

export const ImportCreate = z.object({
  fileName: z.string().max(255).optional(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  snapshotType: z.enum(["FULL", "PARTIAL"]),
  sourceLicense: optText(300),
  sourceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  mapping: z.partialRecord(z.enum(TARGET_FIELDS), z.string().max(200)),
  expectedRows: z.number().int().min(0).max(5_000_000),
  expectedBatches: z.number().int().min(0).max(100_000),
  isDemo: z.boolean().default(false),
  idempotencyKey: z.string().min(8).max(100),
});

const ImportRecord = z.object({
  rowNumber: z.number().int().min(1),
  rbqNumber: z.string().regex(/^\d{8,12}$/),
  rbqNumberSource: z.string().max(40),
  neq: z.string().regex(/^\d{10}$/).nullable(),
  neqSource: z.string().max(40).nullable(),
  legalName: text(300),
  tradeName: z.string().max(300).nullable(),
  municipality: z.string().max(120).nullable(),
  region: z.string().max(120).nullable(),
  postalPrefix: z.string().regex(/^[A-Z]\d[A-Z]$/).nullable(),
  categories: z.array(z.object({ code: z.string().max(20), label: z.string().max(300).nullable() })).max(50),
  status: z.string().max(60).nullable(),
  sourceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export const ImportBatch = z.object({
  batchNo: z.number().int().min(0),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  records: z.array(ImportRecord).max(200),
  errors: z
    .array(z.object({ rowNumber: z.number().int().min(1), code: z.string().max(40), detail: z.string().max(300) }))
    .max(1000)
    .default([]),
});
export const ImportComplete = z.object({ confirmFullSnapshot: z.boolean().default(false) });

export const JobCreate = z.object({
  kind: z.enum(JOB_KINDS),
  /** Fournisseur de recherche ; l'audit utilise toujours http-html-v1. */
  provider: z.enum(["mock", "brave"]).optional(),
  companyIds: z.array(id).min(1).max(100),
  dryRun: z.boolean().default(true),
  confirm: z.boolean().default(false),
  idempotencyKey: z.string().min(8).max(100),
});

export const SettingsPatch = z.object({
  key: z.string().max(60),
  value: z.unknown(),
  version: z.number().int().min(1).optional(),
});

export const ReviewResolve = z.object({
  status: z.enum(["RESOLVED", "DISMISSED"]),
  note: text(1000),
});

export const ReportsQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  scope: z.enum(["real", "demo"]).default("real"),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
