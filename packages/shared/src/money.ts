/** Montants : entiers en cents CAD. Affichage fr-CA. */
const fmt = new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD" });

export function formatCents(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return fmt.format(cents / 100);
}

/** "1 500,50" / "1500.5" / "1500" → 150050. Retourne null si invalide. */
export function parseDollarsToCents(input: string): number | null {
  const s = input.replace(/\s|\u00A0|\u202F|\$|CAD/gi, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

export const microsToCad = (micros: number) => micros / 1_000_000;
export const cadToMicros = (cad: number) => Math.round(cad * 1_000_000);
