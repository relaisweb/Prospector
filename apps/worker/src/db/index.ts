/** Accès D1 : requêtes paramétrées uniquement (jamais d'interpolation de valeurs). */
export type Row = Record<string, unknown>;

export class Db {
  constructor(public d1: D1Database) {}

  prepare(sql: string, ...params: unknown[]): D1PreparedStatement {
    return this.d1.prepare(sql).bind(...params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p)));
  }

  async first<T = Row>(sql: string, ...params: unknown[]): Promise<T | null> {
    return (await this.prepare(sql, ...params).first<T>()) ?? null;
  }

  async all<T = Row>(sql: string, ...params: unknown[]): Promise<T[]> {
    const r = await this.prepare(sql, ...params).all<T>();
    return r.results ?? [];
  }

  async run(sql: string, ...params: unknown[]): Promise<D1Result> {
    return this.prepare(sql, ...params).run();
  }

  /** Exécution atomique (transaction implicite D1). */
  async batch(stmts: D1PreparedStatement[]): Promise<D1Result[]> {
    if (stmts.length === 0) return [];
    return this.d1.batch(stmts);
  }
}

export const bool = (v: unknown): boolean | null => (v == null ? null : v === 1 || v === true);
export const json = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== "string") return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};

/** Curseur opaque (base64url JSON) pour la pagination stable. */
export function encodeCursor(values: unknown[]): string {
  return btoa(JSON.stringify(values)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeCursor(cursor: string | undefined): unknown[] | null {
  if (!cursor) return null;
  try {
    const v = JSON.parse(atob(cursor.replace(/-/g, "+").replace(/_/g, "/"))) as unknown;
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
