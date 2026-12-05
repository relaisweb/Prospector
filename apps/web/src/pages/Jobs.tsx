import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { get, newKey, send } from "../api";
import { MoreButton, usePaged } from "../components/paged";
import { Badge, Button, Card, DateTime, Empty, ErrorBox, Loading, Notice, PageTitle, Select, Table, Td, microsToCad } from "../components/ui";

type J = Record<string, any>;
const STATE_TONE: Record<string, "green" | "red" | "amber" | "slate" | "blue"> = {
  COMPLETED: "green",
  SUCCESS: "green",
  FAILED: "red",
  FINAL_ERROR: "red",
  PAUSED: "amber",
  RETRYABLE_ERROR: "amber",
  PARTIAL: "amber",
  RUNNING: "blue",
  QUEUED: "slate",
  PENDING: "slate",
  CANCELLED: "slate",
  SKIPPED: "slate",
};

export function Jobs() {
  const [sp, setSp] = useSearchParams();
  const ids = useMemo(() => (sp.get("ids") ?? "").split(",").filter(Boolean).slice(0, 100), [sp]);
  const kindParam = sp.get("kind") === "AUDIT" ? "AUDIT" : "SEARCH";
  const list = usePaged<J>(["jobs"], "/jobs", { limit: 20 });
  const budget = list.firstMeta?.budget as J | undefined;
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <>
      <PageTitle subtitle="Recherches et audits par sélection bornée. Estimation des coûts avant confirmation ; plafonds appliqués côté serveur.">Recherches et audits</PageTitle>
      {budget && (
        <Notice>
          Budget du mois : {microsToCad(budget.monthSpentMicros)} dépensés sur {microsToCad(budget.monthlyCad * 1_000_000)} · plafond par traitement {microsToCad(budget.jobCad * 1_000_000)} · {budget.searchesPerDay} recherches/jour · {budget.searchesPerCompany} recherche(s) max par entreprise.
          {!list.firstMeta?.queueBound && " File Cloudflare Queues non liée : utilisez « Traiter » pour exécuter les éléments (mode local)."}
        </Notice>
      )}
      {ids.length > 0 ? (
        <Prepare
          key={ids.join() + kindParam}
          ids={ids}
          kind={kindParam}
          onCreated={(id) => {
            setSp({});
            setOpenId(id);
          }}
        />
      ) : (
        <Notice>
          Pour lancer un traitement, sélectionnez des entreprises dans <Link className="underline" to="/prospects">Prospects</Link> puis « Préparer une recherche » ou « Préparer un audit ».
        </Notice>
      )}
      <h2 className="mb-2 mt-6 text-lg font-semibold text-nuit-900">Historique</h2>
      {list.isLoading && <Loading />}
      <ErrorBox error={list.error} onRetry={() => list.refetch()} />
      {!list.isLoading && list.rows.length === 0 && !list.error && <Empty>Aucun traitement.</Empty>}
      {list.rows.length > 0 && (
        <Table caption="Traitements" head={["Créé", "Type", "Fournisseur", "État", "Éléments", "Coût estimé max", "Détail"]}>
          {list.rows.map((j) => (
            <tr key={j.id}>
              <Td>
                <DateTime iso={j.created_at} />
              </Td>
              <Td>{j.kind === "AUDIT" ? "Audit" : "Recherche"}</Td>
              <Td>{j.provider}</Td>
              <Td>
                <Badge tone={STATE_TONE[j.state]}>{j.state}</Badge> {j.pause_reason && <span className="text-xs">({j.pause_reason})</span>}
              </Td>
              <Td>{Object.entries(j.counters ?? {}).map(([k, v]) => `${k} ${v}`).join(" · ") || j.estimate?.items}</Td>
              <Td>{j.estimate?.highEstimateMicros == null ? "—" : microsToCad(j.estimate.highEstimateMicros)}</Td>
              <Td>
                <Button onClick={() => setOpenId(openId === j.id ? null : j.id)} aria-expanded={openId === j.id}>
                  {openId === j.id ? "Masquer" : "Voir"}
                </Button>
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <MoreButton q={list} />
      {openId && <JobDetail id={openId} />}
    </>
  );
}

function Prepare({ ids, kind, onCreated }: { ids: string[]; kind: "SEARCH" | "AUDIT"; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [provider, setProvider] = useState(kind === "SEARCH" ? "mock" : "");
  const [key] = useState(() => newKey("job"));
  const body = { kind, companyIds: ids, provider: kind === "SEARCH" ? provider : undefined };
  const est = useQuery({ queryKey: ["estimate", kind, provider, ids], queryFn: () => send<{ estimate: J }>("POST", "/jobs", { ...body, dryRun: true, idempotencyKey: newKey("est") }), retry: false });
  const create = useMutation({
    mutationFn: () => send<J>("POST", "/jobs", { ...body, dryRun: false, confirm: true, idempotencyKey: key }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["jobs"] });
      onCreated(r.data.id);
    },
  });
  const e = est.data?.data.estimate;
  return (
    <Card title={`Préparer ${kind === "AUDIT" ? "un audit" : "une recherche"} (${ids.length} entreprise(s))`}>
      {kind === "SEARCH" && (
        <div className="max-w-xs">
          <Select
            label="Fournisseur"
            value={provider}
            onChange={(ev) => setProvider(ev.target.value)}
            options={[
              { value: "mock", label: "Simulation (démo seulement, gratuite)" },
              { value: "brave", label: "Brave Search API (payant, approbation requise)" },
            ]}
          />
        </div>
      )}
      {est.isLoading && <Loading label="Estimation…" />}
      <ErrorBox error={est.error} />
      {e && (
        <>
          <dl className="mb-3 grid grid-cols-2 gap-1 text-sm sm:grid-cols-4">
            <dt className="text-slate-600">Éléments</dt>
            <dd>{e.items}</dd>
            <dt className="text-slate-600">Unités max</dt>
            <dd>{e.maxUnits}</dd>
            <dt className="text-slate-600">Coût max estimé</dt>
            <dd>{e.highEstimateMicros == null ? "inconnu (prix non configuré)" : microsToCad(e.highEstimateMicros)}</dd>
            <dt className="text-slate-600">Plafond du traitement</dt>
            <dd>{microsToCad(e.jobCapMicros)}</dd>
          </dl>
          <p className="mb-2 text-sm">
            Fournisseur : <strong>{e.provider}</strong> — {e.providerEnabled ? <Badge tone="green">activé</Badge> : <Badge tone="red">désactivé</Badge>} {e.providerReason}
          </p>
          {e.skipped.length > 0 && (
            <details className="mb-2 text-sm">
              <summary className="cursor-pointer">{e.skipped.length} entreprise(s) ignorée(s)</summary>
              <ul className="ml-4 list-disc">
                {e.skipped.map((s: J) => (
                  <li key={s.companyId}>
                    <Link className="underline" to={`/prospects/${s.companyId}`}>
                      {s.companyId}
                    </Link>{" "}
                    : {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!e.withinJobCap && e.providerEnabled && <Notice tone="warn">Estimation au-delà du plafond par traitement ou coût inconnu : réduisez la sélection.</Notice>}
          <ErrorBox error={create.error} />
          <Button variant="primary" onClick={() => create.mutate()} busy={create.isPending} disabled={!e.providerEnabled || e.items === 0 || !e.withinJobCap}>
            Confirmer et créer le traitement
          </Button>
        </>
      )}
    </Card>
  );
}

function JobDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["job", id], queryFn: () => get<J>(`/jobs/${id}`), refetchInterval: (query) => (["RUNNING", "QUEUED"].includes(query.state.data?.data.state) ? 3000 : false) });
  const act = useMutation({
    mutationFn: (path: string) => send("POST", `/jobs/${id}/${path}`),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["job", id] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
  const j = q.data?.data;
  return (
    <Card title="Détail du traitement" className="mt-4">
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      {j && (
        <>
          <p className="mb-2 text-sm">
            <Badge tone={STATE_TONE[j.state]}>{j.state}</Badge> {j.kind} · {j.provider} · créé <DateTime iso={j.created_at} /> {j.pause_reason && <>· pause : {j.pause_reason}</>}
          </p>
          <div className="mb-3 flex flex-wrap gap-2">
            {["QUEUED", "RUNNING"].includes(j.state) && (
              <Button variant="primary" onClick={() => act.mutate("process?limit=10")} busy={act.isPending}>
                Traiter (10 éléments)
              </Button>
            )}
            {j.state === "PAUSED" && <Button onClick={() => act.mutate("resume")}>Reprendre</Button>}
            {["QUEUED", "RUNNING", "PAUSED"].includes(j.state) && (
              <Button variant="danger" onClick={() => act.mutate("cancel")}>
                Annuler
              </Button>
            )}
            {j.items.some((i: J) => i.state === "RETRYABLE_ERROR") && <Button onClick={() => act.mutate("retry")}>Relancer les erreurs réessayables</Button>}
          </div>
          <ErrorBox error={act.error} />
          <Table caption="Éléments du traitement" head={["Entreprise", "État", "Tentatives", "Prochain essai", "Erreur"]}>
            {j.items.map((i: J) => (
              <tr key={i.id}>
                <Td>
                  <Link className="text-accent-700 underline" to={`/prospects/${i.company_id}`}>
                    {i.trade_name || i.legal_name}
                  </Link>
                </Td>
                <Td>
                  <Badge tone={STATE_TONE[i.state]}>{i.state}</Badge>
                </Td>
                <Td>{i.attempts}</Td>
                <Td>
                  <DateTime iso={i.next_attempt_at} />
                </Td>
                <Td>{i.error_code ? `${i.error_code} — ${i.error_detail ?? ""}` : "—"}</Td>
              </tr>
            ))}
          </Table>
          {j.usage?.length > 0 && (
            <p className="mt-2 text-xs text-slate-600">
              Utilisation API : {j.usage.map((u: J) => `${u.provider} ${u.state} ×${u.n} (${microsToCad(u.micros ?? 0)})`).join(" · ")}
            </p>
          )}
        </>
      )}
    </Card>
  );
}
