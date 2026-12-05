/**
 * Contrat de sortie de l'IA optionnelle (§4.3). L'IA n'a aucun effet direct sur le
 * score ni la conformité. Toute opportunité doit référencer une observation existante.
 */
import { z } from "zod";

export const AiOutputSchema = z.object({
  summary: z.string().max(1500),
  opportunities: z
    .array(z.object({ observationId: z.string().max(64), reason: z.string().max(500), confidence: z.enum(["LOW", "MEDIUM", "HIGH"]) }))
    .max(10),
  recommendedOfferId: z.string().max(64).nullable(),
  callScript: z.string().max(2000),
  emailDraft: z.string().max(4000),
  questions: z.array(z.string().max(300)).max(10),
  warnings: z.array(z.string().max(300)).max(10),
});
export type AiOutput = z.infer<typeof AiOutputSchema>;

const FORBIDDEN_CLAIMS = [/garanti/i, /premi[eè]re (position|page) (de |sur )?google/i, /\d+\s*%?\s*(de )?(nouveaux )?clients/i, /doubler (vos|votre)/i];

export type AiValidation = { ok: true; value: AiOutput } | { ok: false; errors: string[] };

export function validateAiOutput(raw: unknown, observationIds: Set<string>, offerIds: Set<string>): AiValidation {
  let data = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, errors: ["JSON invalide"] };
    }
  }
  const parsed = AiOutputSchema.safeParse(data);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const v = parsed.data;
  const errors: string[] = [];
  for (const o of v.opportunities) if (!observationIds.has(o.observationId)) errors.push(`Observation inconnue : ${o.observationId}`);
  if (v.recommendedOfferId && !offerIds.has(v.recommendedOfferId)) errors.push("Offre recommandée inconnue");
  const text = [v.summary, v.callScript, v.emailDraft].join("\n");
  for (const re of FORBIDDEN_CLAIMS) if (re.test(text)) errors.push(`Affirmation interdite : ${re.source}`);
  return errors.length ? { ok: false, errors } : { ok: true, value: v };
}
