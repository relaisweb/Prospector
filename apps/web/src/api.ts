/** Client API : même origine, JSON, erreurs normalisées. Aucun secret côté navigateur. */
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId?: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const BASE = "/api/v1";

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
      signal: init.signal,
    });
  } catch {
    throw new ApiFailure(0, "NETWORK", "Connexion impossible au serveur. Vérifiez votre réseau puis réessayez.");
  }
  const type = res.headers.get("Content-Type") ?? "";
  if (!type.includes("application/json")) {
    if (!res.ok) throw new ApiFailure(res.status, "HTTP_" + res.status, `Erreur serveur (${res.status}).`);
    return (await res.text()) as T;
  }
  const payload = (await res.json()) as { data?: T; meta?: unknown; error?: { code: string; message: string; requestId?: string; details?: unknown } };
  if (!res.ok || payload.error) {
    const e = payload.error ?? { code: "HTTP_" + res.status, message: `Erreur (${res.status}).` };
    throw new ApiFailure(res.status, e.code, e.message, e.requestId, e.details);
  }
  return payload as T;
}

export interface Envelope<T> {
  data: T;
  meta?: { nextCursor?: string | null; [k: string]: unknown };
}

export const get = <T>(path: string, signal?: AbortSignal) => api<Envelope<T>>(path, { signal });
export const send = <T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => api<Envelope<T>>(path, { method, body: body ?? (method === "DELETE" ? undefined : {}) });

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

export function newKey(prefix = "ui"): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

/** Message utilisateur lisible ; conflit de version explicite. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.status === 409) return `${e.message} Rechargez la fiche pour voir la version actuelle.`;
    if (e.status === 401 || e.status === 403) return `${e.message} (accès refusé)`;
    return e.requestId ? `${e.message} (réf. ${e.requestId})` : e.message;
  }
  return e instanceof Error ? e.message : "Erreur inattendue.";
}
