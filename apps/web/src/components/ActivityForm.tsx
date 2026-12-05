import { ACTIVITY_RESULTS, ACTIVITY_TYPES, LABELS, TASK_CHANNELS } from "@rwp/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { send } from "../api";
import { Button, Checkbox, ErrorBox, Notice, Select, TextArea, TextInput, isoToLocalInput, localInputToIso } from "./ui";

const CHANNEL_LABEL: Record<string, string> = { PHONE: "Téléphone", EMAIL: "Courriel", MEETING: "Rencontre", INTERNAL: "Interne" };

/** Enregistrement d'une activité manuelle (appel, note…) et de la prochaine action. */
export function ActivityForm({ companyId, opportunityId, defaultType = "CALL", onDone }: { companyId: string; opportunityId?: string | null; defaultType?: string; onDone?: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState(defaultType);
  const [result, setResult] = useState<string>("");
  const [note, setNote] = useState("");
  const [withTask, setWithTask] = useState(true);
  const [taskTitle, setTaskTitle] = useState("Relancer");
  const [taskChannel, setTaskChannel] = useState("PHONE");
  const [due, setDue] = useState(() => isoToLocalInput(new Date(Date.now() + 3 * 86_400_000).toISOString()));
  const blocking = result === "REFUSED" || result === "EXCLUSION";
  const m = useMutation({
    mutationFn: () =>
      send("POST", "/activities", {
        companyId,
        opportunityId: opportunityId ?? null,
        type,
        result: result || null,
        note: note || null,
        nextTask: withTask && !blocking ? { title: taskTitle, dueAt: localInputToIso(due), channel: taskChannel } : undefined,
      }),
    onSuccess: () => {
      qc.invalidateQueries();
      onDone?.();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  return (
    <form onSubmit={submit}>
      <Select label="Type" value={type} onChange={(e) => setType(e.target.value)} options={ACTIVITY_TYPES.map((t) => ({ value: t, label: LABELS.activityType[t] }))} />
      <Select
        label="Résultat"
        value={result}
        onChange={(e) => setResult(e.target.value)}
        options={[{ value: "", label: "— aucun —" }, ...ACTIVITY_RESULTS.map((r) => ({ value: r, label: LABELS.activityResult[r] }))]}
      />
      {blocking && (
        <Notice tone="warn">
          {result === "EXCLUSION" ? "Une exclusion globale sera appliquée immédiatement : tâches annulées, aucune action de prospection possible." : "Le refus bloque immédiatement le canal utilisé (exclusion globale si aucun canal) et annule les tâches concernées."}
        </Notice>
      )}
      <TextArea label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} hint="Pas de renseignement personnel inutile." />
      {!blocking && (
        <fieldset className="mb-3 rounded border border-slate-200 p-2">
          <legend className="px-1 text-sm font-medium">Prochaine action</legend>
          <Checkbox label="Créer une tâche de suivi" checked={withTask} onChange={(e) => setWithTask(e.target.checked)} />
          {withTask && (
            <>
              <TextInput label="Titre" value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} required maxLength={200} />
              <Select label="Canal" value={taskChannel} onChange={(e) => setTaskChannel(e.target.value)} options={TASK_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] ?? c }))} />
              <TextInput label="Échéance" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} required />
            </>
          )}
        </fieldset>
      )}
      <ErrorBox error={m.error} />
      <Button type="submit" variant="primary" busy={m.isPending}>
        Enregistrer
      </Button>
    </form>
  );
}
export { CHANNEL_LABEL };
