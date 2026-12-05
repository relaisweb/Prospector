/**
 * SearchProvider interchangeables. Par défaut : recherche manuelle assistée (aucun appel).
 * mock : résultats fictifs, uniquement pour les fiches de démonstration.
 * brave : désactivé tant que la clé, l'approbation, les droits de stockage et le prix
 * ne sont pas configurés (§3.2). Non testé avec une vraie clé.
 */
import type { Env } from "../env.js";
import type { Settings } from "../services/settings.js";
import type { Deps } from "../types.js";

export type SearchStatus = "OK" | "NO_KEY" | "DISABLED" | "RATE_LIMITED" | "TIMEOUT" | "FORBIDDEN" | "ERROR" | "BAD_RESPONSE";
export interface SearchOutcome {
  status: SearchStatus;
  results: { url: string; title: string }[];
  retryAfterSeconds?: number;
  /** true si la requête n'a pas atteint le fournisseur (aucun coût). */
  notSent?: boolean;
}

export interface SearchProvider {
  name: "manual" | "mock" | "brave";
  sourceId: string;
  availability(env: Env, s: Settings): { enabled: boolean; reason: string };
  costPerRequestMicros(s: Settings): number | null;
  search(q: string, ctx: { env: Env; deps: Deps; company: { is_demo: number; search_name: string; legal_name: string; municipality: string | null } }): Promise<SearchOutcome>;
}

export const manualProvider: SearchProvider = {
  name: "manual",
  sourceId: "src_manual",
  availability: () => ({ enabled: false, reason: "Recherche manuelle : effectuée par une personne depuis la fiche (aucune automatisation)." }),
  costPerRequestMicros: () => 0,
  search: async () => ({ status: "DISABLED", results: [], notSent: true }),
};

function slug(s: string) {
  return s.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

export const mockProvider: SearchProvider = {
  name: "mock",
  sourceId: "src_mock_search",
  availability: (env, s) =>
    s.providers.mockSearch.enabled && env.APP_ENV !== "production"
      ? { enabled: true, reason: "Simulation (démo) : résultats fictifs, fiches de démonstration seulement." }
      : { enabled: false, reason: "Simulation désactivée (production ou paramètre)." },
  costPerRequestMicros: () => 0,
  async search(_q, { company }) {
    if (!company.is_demo) return { status: "DISABLED", results: [], notSent: true };
    const n = company.search_name;
    if (n.includes("erreur")) return { status: "ERROR", results: [] };
    if (n.includes("quota")) return { status: "RATE_LIMITED", results: [], retryAfterSeconds: 60 };
    if (n.includes("sans site")) return { status: "OK", results: [{ url: "https://www.pagesjaunes.ca/demo-annuaire", title: `${company.legal_name} — annuaire` }] };
    return {
      status: "OK",
      results: [
        { url: `https://${slug(company.legal_name)}.exemple-demo.ca/`, title: `${company.legal_name} ${company.municipality ?? ""}` },
        { url: "https://www.facebook.com/demo-page", title: `${company.legal_name} | Facebook` },
      ],
    };
  },
};

export const braveProvider: SearchProvider = {
  name: "brave",
  sourceId: "src_brave",
  availability(env, s) {
    const b = s.providers.brave;
    if (!env.BRAVE_SEARCH_API_KEY) return { enabled: false, reason: "Clé BRAVE_SEARCH_API_KEY non configurée." };
    if (!b.approved || !b.storageRightsValidated) return { enabled: false, reason: "Conditions d'utilisation et droits de stockage non approuvés dans les paramètres." };
    if (b.costPerRequestMicros == null) return { enabled: false, reason: "Prix par requête inconnu : aucun appel payant." };
    return { enabled: true, reason: "Approuvé et configuré (non testé avec une vraie clé dans ce dépôt)." };
  },
  costPerRequestMicros: (s) => s.providers.brave.costPerRequestMicros,
  async search(q, { env, deps }) {
    if (!env.BRAVE_SEARCH_API_KEY) return { status: "NO_KEY", results: [], notSent: true };
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&country=CA&search_lang=fr&count=10`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), deps.searchTimeoutMs ?? 10_000);
    try {
      const req = new Request(url, { headers: { Accept: "application/json", "X-Subscription-Token": env.BRAVE_SEARCH_API_KEY }, signal: ctrl.signal });
      const res = await (deps.searchFetch ?? fetch)(req);
      if (res.status === 401 || res.status === 403) return { status: "FORBIDDEN", results: [] };
      if (res.status === 429) return { status: "RATE_LIMITED", results: [], retryAfterSeconds: Number(res.headers.get("Retry-After")) || 60 };
      if (res.status >= 500) return { status: "ERROR", results: [] };
      if (!res.ok) return { status: "BAD_RESPONSE", results: [] };
      const j = (await res.json()) as { web?: { results?: { url?: unknown; title?: unknown }[] } };
      const results = (j.web?.results ?? [])
        .filter((r): r is { url: string; title: string } => typeof r.url === "string" && typeof r.title === "string")
        .slice(0, 10)
        .map((r) => ({ url: r.url, title: r.title.slice(0, 200) }));
      return { status: "OK", results };
    } catch {
      return { status: ctrl.signal.aborted ? "TIMEOUT" : "ERROR", results: [] };
    } finally {
      clearTimeout(timer);
    }
  },
};

export const SEARCH_PROVIDERS = { manual: manualProvider, mock: mockProvider, brave: braveProvider } as const;
export type SearchProviderName = keyof typeof SEARCH_PROVIDERS;

export function selectSearchProvider(env: Env, _s: Settings): SearchProvider {
  const name = (env.SEARCH_PROVIDER ?? "manual") as SearchProviderName;
  return SEARCH_PROVIDERS[name] ?? manualProvider;
}
