/** Calculs d'indicateurs (§11). Dénominateur nul → null (affiché « N/A »). */

export function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface SubscriptionRow {
  monthlyCents: number | null;
  subscriptionStart: string | null;
  subscriptionEnd: string | null;
}

/** MRR à une date : abonnements démarrés et non terminés à cette date, hors taxes. */
export function computeMrr(rows: SubscriptionRow[], atIso: string): number {
  return rows.reduce((sum, r) => {
    if (!r.monthlyCents || !r.subscriptionStart) return sum;
    if (r.subscriptionStart > atIso) return sum;
    if (r.subscriptionEnd && r.subscriptionEnd <= atIso) return sum;
    return sum + r.monthlyCents;
  }, 0);
}
