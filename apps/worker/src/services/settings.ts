/** Configuration non secrète stockée dans la table settings, avec valeurs par défaut. */
import { DEFAULT_WEIGHTS, TRADES, type PriorityWeights } from "@rwp/shared";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { json } from "../db/index.js";
import type { Env } from "../env.js";
import { numVar } from "../env.js";

export const SETTING_SCHEMAS = {
  targets: z.object({
    trades: z.array(z.string().max(60)).max(50),
    regions: z.array(z.string().max(120)).max(50),
    municipalities: z.array(z.string().max(120)).max(500),
  }),
  categoryTradeMapping: z.record(z.string().max(20), z.string().max(60)),
  scoringWeights: z.object({
    version: z.number().int().min(1),
    need: z.object({
      noSiteValidated: z.number().int().min(0).max(50),
      socialOnlyValidated: z.number().int().min(0).max(50),
      httpsMissing: z.number().int().min(0).max(50),
      viewportMissing: z.number().int().min(0).max(50),
      ctaMissing: z.number().int().min(0).max(50),
      formMissing: z.number().int().min(0).max(50),
      infoMissing: z.number().int().min(0).max(50),
      majorDefectConfirmed: z.number().int().min(0).max(50),
      max: z.literal(50),
    }),
    fit: z.object({ tradeTargeted: z.number().int().min(0).max(25), zoneTargeted: z.number().int().min(0).max(25), residentialConfirmed: z.number().int().min(0).max(25), max: z.literal(25) }),
    activity: z.object({ licenseActive: z.number().int().min(0).max(15), recentProject: z.number().int().min(0).max(15), recentActivity: z.number().int().min(0).max(15), max: z.literal(15) }),
    reach: z.object({ phoneConfirmed: z.number().int().min(0).max(10), extraChannelConfirmed: z.number().int().min(0).max(10), max: z.literal(10) }),
  }),
  daily: z.object({ size: z.number().int().min(1).max(100), minScore: z.number().int().min(0).max(100) }),
  budget: z.object({
    monthlyCad: z.number().min(0).max(10_000),
    jobCad: z.number().min(0).max(1_000),
    searchesPerDay: z.number().int().min(0).max(10_000),
    searchesPerCompany: z.number().int().min(1).max(5),
    concurrencyPerProvider: z.number().int().min(1).max(10),
  }),
  providers: z.object({
    brave: z.object({ approved: z.boolean(), approvalNote: z.string().max(1000).nullable(), costPerRequestMicros: z.number().int().min(0).nullable(), storageRightsValidated: z.boolean() }),
    mockSearch: z.object({ enabled: z.boolean() }),
    httpAudit: z.object({ enabled: z.boolean() }),
    ai: z.object({ enabled: z.boolean(), provider: z.enum(["disabled", "anthropic", "openai", "workers-ai"]), model: z.string().max(100).nullable() }),
  }),
  sender: z.object({
    businessName: z.string().max(200).nullable(),
    postalAddress: z.string().max(300).nullable(),
    contactEmail: z.string().max(200).nullable(),
    contactPhone: z.string().max(40).nullable(),
    unsubscribeText: z.string().max(500).nullable(),
  }),
  retention: z.object({ auditDays: z.number().int().min(1), inactiveProspectMonths: z.number().int().min(1), rawFileDays: z.number().int().min(1), logsDays: z.number().int().min(1) }),
  compliance: z.object({
    callWindowStart: z.string().regex(/^\d{2}:\d{2}$/),
    callWindowEnd: z.string().regex(/^\d{2}:\d{2}$/),
    maxFollowUps: z.number().int().min(0).max(5),
    dnclReviewed: z.boolean(),
    privacyOfficer: z.string().max(200).nullable(),
  }),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTING_SCHEMAS)[K]> };

export function defaultSettings(env: Env): Settings {
  return {
    targets: { trades: Object.keys(TRADES), regions: ["Capitale-Nationale", "Chaudière-Appalaches"], municipalities: ["Québec", "Lévis"] },
    // Aucune correspondance RBQ → métier par défaut : nomenclature officielle à vérifier (§4.2).
    categoryTradeMapping: {},
    scoringWeights: DEFAULT_WEIGHTS as Settings["scoringWeights"],
    daily: { size: 10, minScore: 0 },
    budget: {
      monthlyCad: numVar(env.MAX_MONTHLY_API_COST_CAD, 20),
      jobCad: numVar(env.MAX_JOB_API_COST_CAD, 2),
      searchesPerDay: numVar(env.MAX_SEARCHES_PER_DAY, 100),
      searchesPerCompany: Math.min(5, Math.max(1, numVar(env.MAX_SEARCHES_PER_COMPANY, 2))),
      concurrencyPerProvider: 2,
    },
    providers: {
      brave: { approved: false, approvalNote: null, costPerRequestMicros: null, storageRightsValidated: false },
      mockSearch: { enabled: env.APP_ENV === "development" || env.APP_ENV === "test" },
      httpAudit: { enabled: true },
      ai: { enabled: false, provider: "disabled", model: null },
    },
    sender: { businessName: "Relais Web", postalAddress: null, contactEmail: null, contactPhone: null, unsubscribeText: null },
    retention: { auditDays: 90, inactiveProspectMonths: 12, rawFileDays: 7, logsDays: 30 },
    compliance: { callWindowStart: "09:00", callWindowEnd: "21:00", maxFollowUps: 2, dnclReviewed: false, privacyOfficer: null },
  };
}

export async function loadSettings(db: Db, env: Env): Promise<Settings & { _versions: Record<string, number> }> {
  const rows = await db.all<{ key: string; value_json: string; version: number }>("SELECT key, value_json, version FROM settings");
  const s = defaultSettings(env) as Settings & { _versions: Record<string, number> };
  s._versions = {};
  for (const r of rows) {
    if (!(r.key in SETTING_SCHEMAS)) continue;
    const key = r.key as SettingKey;
    const parsed = SETTING_SCHEMAS[key].safeParse(json(r.value_json, null));
    if (parsed.success) (s as Record<string, unknown>)[key] = parsed.data;
    s._versions[key] = r.version;
  }
  return s;
}

export const weightsOf = (s: Settings) => s.scoringWeights as PriorityWeights;
