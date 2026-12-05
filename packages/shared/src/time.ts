/** Dates : stockage UTC ISO 8601, affichage America/Toronto. */
import { TIMEZONE } from "./constants.js";

export const nowIso = () => new Date().toISOString();

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Jour civil à Toronto (YYYY-MM-DD) pour une date ISO. */
export function torontoDay(iso: string | Date = new Date()): string {
  return dayFmt.format(typeof iso === "string" ? new Date(iso) : iso);
}
export const torontoMonth = (iso: string | Date = new Date()) => torontoDay(iso).slice(0, 7);

const displayFmt = new Intl.DateTimeFormat("fr-CA", { timeZone: TIMEZONE, dateStyle: "medium", timeStyle: "short" });
const dateFmt = new Intl.DateTimeFormat("fr-CA", { timeZone: TIMEZONE, dateStyle: "medium" });

export function formatDateTime(iso: string | null | undefined): string {
  return iso ? displayFmt.format(new Date(iso)) : "—";
}
export function formatDate(iso: string | null | undefined): string {
  return iso ? dateFmt.format(new Date(iso)) : "—";
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

export function isOlderThanDays(iso: string | null | undefined, days: number, now = new Date().toISOString()): boolean {
  if (!iso) return false;
  return new Date(now).getTime() - new Date(iso).getTime() > days * 86_400_000;
}

/** Décalage UTC de Toronto (en minutes) à un instant donné. */
function torontoOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, timeZoneName: "longOffset" }).formatToParts(at);
  const tz = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-05:00";
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(tz);
  if (!m) return -300;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** Début (UTC ISO) d'un jour civil torontois YYYY-MM-DD. */
export function torontoDayStartUtc(day: string): string {
  const guess = new Date(`${day}T00:00:00Z`);
  const off = torontoOffsetMinutes(new Date(guess.getTime() + 12 * 3_600_000));
  return new Date(guess.getTime() - off * 60_000).toISOString();
}

/** Décale un jour civil YYYY-MM-DD de n jours (arithmétique de calendrier, sans fuseau). */
export function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
