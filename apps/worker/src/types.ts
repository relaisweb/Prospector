import type { Role } from "@rwp/shared";
import type { Db } from "./db/index.js";
import type { Env } from "./env.js";

export interface AppUser {
  id: string;
  email: string;
  role: Role;
  dev: boolean;
}

/** Dépendances injectables (tests : fixtures, faux DNS, faux JWKS). */
export interface Deps {
  fetchJwks?: (url: string) => Promise<{ keys: JsonWebKey[] }>;
  /** fetch utilisé pour les sites audités (sans cookies ni entêtes internes). */
  auditFetch?: (req: Request) => Promise<Response>;
  /** Résolution DNS → adresses IP (DoH par défaut). */
  resolveDns?: (host: string) => Promise<string[]>;
  searchFetch?: (req: Request) => Promise<Response>;
  /** Délai des appels de recherche (10 s par défaut). */
  searchTimeoutMs?: number;
  /** Audits servis par des pages fixtures (seed démo) : marqués is_fixture. */
  auditIsFixture?: boolean;
  now?: () => Date;
  /** Attente entre requêtes (désactivable en test). */
  sleep?: (ms: number) => Promise<void>;
}

export type AppBindings = {
  Bindings: Env;
  Variables: { user: AppUser; requestId: string; db: Db; deps: Deps };
};
