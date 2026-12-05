import { TASK_CHANNELS, TASK_PRIORITIES } from "@rwp/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { send } from "../api";
import { CHANNEL_LABEL } from "../components/ActivityForm";
import { MoreButton, usePaged } from "../components/paged";
import { Badge, Button, DateTime, DemoBadge, Dialog, Empty, ErrorBox, Loading, PageTitle, Select, Table, Td, TextInput, isoToLocalInput, localInputToIso } from "../components/ui";
import { useStoredState } from "../scope";

type Task = Record<string, any>;

export function TaskRowActions({ task }: { task: Task }) {
  const qc = useQueryClient();
  const [postpone, setPostpone] = useState(false);
  const [due, setDue] = useState(() => isoToLocalInput(new Date(Date.now() + 86_400_000).toISOString()));
  const m = useMutation({
    mutationFn: (b: { action: string; dueAt?: string; reason?: string }) => send("PATCH", `/tasks/${task.id}`, { version: task.version, ...b }),
    onSuccess: () => {
      setPostpone(false);
      qc.invalidateQueries();
    },
  });
  if (task.status !== "OPEN") return <Badge>{task.status === "DONE" ? "Faite" : "Annulée"}</Badge>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Button onClick={() => m.mutate({ action: "COMPLETE" })} busy={m.isPending}>
        Terminer
      </Button>
      <Button onClick={() => setPostpone(true)}>Reporter</Button>
      <Button variant="ghost" onClick={() => m.mutate({ action: "CANCEL", reason: "Annulée manuellement" })}>
        Annuler
      </Button>
      <ErrorBox error={m.error} />
      <Dialog open={postpone} title="Reporter la tâche" onClose={() => setPostpone(false)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate({ action: "POSTPONE", dueAt: localInputToIso(due) });
          }}
        >
          <TextInput label="Nouvelle échéance" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} required />
          <Button type="submit" variant="primary" busy={m.isPending}>
            Reporter
          </Button>
        </form>
      </Dialog>
    </span>
  );
}

export function NewTaskForm({ companyId, opportunityId, onDone }: { companyId?: string; opportunityId?: string; onDone?: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [channel, setChannel] = useState("PHONE");
  const [priority, setPriority] = useState("NORMAL");
  const [due, setDue] = useState(() => isoToLocalInput(new Date(Date.now() + 86_400_000).toISOString()));
  const m = useMutation({
    mutationFn: () => send("POST", "/tasks", { companyId: companyId ?? null, opportunityId: opportunityId ?? null, title, channel, priority, dueAt: localInputToIso(due) }),
    onSuccess: () => {
      setTitle("");
      qc.invalidateQueries();
      onDone?.();
    },
  });
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <TextInput label="Titre" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
      <Select label="Canal" value={channel} onChange={(e) => setChannel(e.target.value)} options={TASK_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] ?? c }))} />
      <Select label="Priorité" value={priority} onChange={(e) => setPriority(e.target.value)} options={TASK_PRIORITIES.map((p) => ({ value: p, label: { LOW: "Basse", NORMAL: "Normale", HIGH: "Haute" }[p] }))} />
      <TextInput label="Échéance" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} required />
      <ErrorBox error={m.error} />
      <Button type="submit" variant="primary" busy={m.isPending}>
        Créer la tâche
      </Button>
    </form>
  );
}

export function Tasks() {
  const [f, setF] = useStoredState("tasks.filters", { status: "OPEN", due: "all" });
  const [creating, setCreating] = useState(false);
  const q = usePaged<Task>(["tasks"], "/tasks", { status: f.status || undefined, due: f.due, limit: 50 });
  return (
    <>
      <PageTitle actions={<Button variant="primary" onClick={() => setCreating(true)}>Nouvelle tâche</Button>} subtitle="Les relances sont des tâches internes, jamais des envois automatiques.">
        Tâches
      </PageTitle>
      <div className="mb-3 grid gap-2 sm:grid-cols-3">
        <Select
          label="État"
          value={f.status}
          onChange={(e) => setF({ ...f, status: e.target.value })}
          options={[
            { value: "OPEN", label: "Ouvertes" },
            { value: "DONE", label: "Faites" },
            { value: "CANCELLED", label: "Annulées" },
            { value: "", label: "Toutes" },
          ]}
        />
        <Select
          label="Échéance"
          value={f.due}
          onChange={(e) => setF({ ...f, due: e.target.value })}
          options={[
            { value: "all", label: "Toutes" },
            { value: "overdue", label: "En retard" },
            { value: "today", label: "Aujourd'hui" },
            { value: "week", label: "7 prochains jours" },
          ]}
        />
      </div>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {!q.isLoading && q.rows.length === 0 && !q.error && <Empty>Aucune tâche pour ces filtres.</Empty>}
      {q.rows.length > 0 && (
        <Table caption="Liste des tâches" head={["Échéance", "Tâche", "Entreprise", "Canal", "Actions"]}>
          {q.rows.map((t) => (
            <tr key={t.id}>
              <Td>
                <DateTime iso={t.due_at} /> {t.overdue ? <Badge tone="red">en retard</Badge> : null}
              </Td>
              <Td>
                {t.title} {t.priority === "HIGH" && <Badge tone="amber">haute</Badge>}
              </Td>
              <Td>
                {t.company_id ? (
                  <Link className="text-accent-700 underline" to={`/prospects/${t.company_id}`}>
                    {t.trade_name || t.legal_name}
                  </Link>
                ) : (
                  "—"
                )}{" "}
                <DemoBadge isDemo={t.is_demo} />
              </Td>
              <Td>{CHANNEL_LABEL[t.channel] ?? t.channel}</Td>
              <Td>
                <TaskRowActions task={t} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <MoreButton q={q} />
      <Dialog open={creating} title="Nouvelle tâche" onClose={() => setCreating(false)}>
        <NewTaskForm onDone={() => setCreating(false)} />
      </Dialog>
    </>
  );
}
