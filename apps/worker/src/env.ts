/** Bindings et variables du Worker. Les secrets viennent de `wrangler secret` ou `.dev.vars`. */
export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  ENRICH_QUEUE?: Queue<{ jobId: string }>;
  APP_ENV?: string;
  APP_BASE_URL?: string;
  TIMEZONE?: string;
  DEFAULT_CURRENCY?: string;
  SEARCH_PROVIDER?: string;
  AI_PROVIDER?: string;
  AUTO_ENRICHMENT_ENABLED?: string;
  MAX_MONTHLY_API_COST_CAD?: string;
  MAX_JOB_API_COST_CAD?: string;
  MAX_SEARCHES_PER_DAY?: string;
  MAX_SEARCHES_PER_COMPANY?: string;
  CLOUDFLARE_ACCESS_TEAM_DOMAIN?: string;
  CLOUDFLARE_ACCESS_AUD?: string;
  ADMIN_ALLOWLIST?: string;
  BRAVE_SEARCH_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  SUPPRESSION_HMAC_SECRET?: string;
  /** Mode développement : utilisateur fictif. Refusé hors APP_ENV=development et hors localhost. */
  DEV_AUTH?: string;
}

export const isProduction = (env: Env) => env.APP_ENV !== "development" && env.APP_ENV !== "test";

export function numVar(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
