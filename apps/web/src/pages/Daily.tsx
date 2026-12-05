import { TRADES, formatPhone } from "@rwp/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { get, qs } from "../api";
import { ActivityForm } from "../components/ActivityForm";
import { safeHref, Button, Card, DateTime, DemoBadge, Dialog, Empty, ErrorBox, Loading, Notice, PageTitle, PriorityBadge, WebStatusBadge } from "../components/ui";
import { useScope } from "../scope";
import { TaskRowActions } from "./Tasks";

interface QueueItem {
  company: Record<string, any>;
  phone: string | null;
  website: string | null;
  reasons: string[];
  script: { full: string };
}
interface DailyData {
  size: number;
  queue: QueueItem[];
  tasks: Record<string, any>[];
  callWindow: { start: string; end: string };
  generatedAt: string;
}

export function Daily() {
  const { scope } = useScope();
  const q = useQuery({ queryKey: ["daily", scope], queryFn: () => get<DailyData>(`/daily${qs({ scope })}`) });
  const [logFor, setLogFor] = useState<QueueItem | null>(null);
  const [scriptOpen, setScriptOpen] = useState<string | null>(null);
  const d = q.data?.data;
  return (
    <>
      <PageTitle subtitle="File du jour : appels décidés et effectués par vous. Aucun envoi automatique.">Ma journée</PageTitle>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {d && (
        <div className="space-y-4">
          <Notice>
            Plage d'appel configurée : {d.callWindow.start}–{d.callWindow.end} (heure locale). Vérifiez la LNNTE avant tout appel de télémarketing si applicable.
          </Notice>
          <Card title={`File du jour (${d.queue.length}/${d.size})`}>
            {d.queue.length === 0 ? (
              <Empty>Aucun prospect admissible : il faut des fiches vérifiées, un téléphone d'entreprise confirmé, un score définitif et aucune exclusion.</Empty>
            ) : (
              <ol className="space-y-3">
                {d.queue.map((it) => (
                  <li key={it.company.id} className="rounded-md border border-slate-200 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <Link to={`/prospects/${it.company.id}`} className="font-semibold text-accent-700 underline">
                          {it.company.trade_name || it.company.legal_name}
                        </Link>{" "}
                        <DemoBadge isDemo={it.company.is_demo} />
                        <p className="text-sm text-slate-600">
                          {it.company.municipality ?? "Ville inconnue"} · {it.company.primary_trade ? (TRADES[it.company.primary_trade] ?? it.company.primary_trade) : "métier inconnu"}
                        </p>
                      </div>
                      <PriorityBadge priority={it.company.priority} score={it.company.score_current} />
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2 text-sm">
                      <WebStatusBadge status={it.company.web_status} validated={it.company.web_status_validated} confidence={it.company.web_confidence} />
                    </div>
                    {it.reasons.length > 0 && (
                      <p className="mt-2 text-sm">
                        <span className="font-medium">Raisons du classement :</span> {it.reasons.join(" · ")}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {it.phone && (
                        <a className="inline-flex min-h-10 items-center rounded-md border border-accent-700 bg-accent-600 px-3 text-sm font-medium text-white" href={`tel:${it.phone}`}>
                          Appeler {formatPhone(it.phone)}
                        </a>
                      )}
                      {it.website && (
                        <a className="inline-flex min-h-10 items-center rounded-md border border-slate-300 px-3 text-sm" href={safeHref(it.website)} target="_blank" rel="noopener noreferrer nofollow">
                          Ouvrir le site ↗
                        </a>
                      )}
                      <Button onClick={() => setScriptOpen(scriptOpen === it.company.id ? null : it.company.id)} aria-expanded={scriptOpen === it.company.id}>
                        Script d'appel
                      </Button>
                      <Button variant="primary" onClick={() => setLogFor(it)}>
                        Enregistrer le résultat
                      </Button>
                    </div>
                    {scriptOpen === it.company.id && (
                      <div className="mt-2 rounded bg-slate-50 p-3 text-sm">
                        <p className="whitespace-pre-wrap">{it.script.full}</p>
                        <Button className="mt-2" onClick={() => navigator.clipboard?.writeText(it.script.full)}>
                          Copier le script
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Card>
          <Card title="Tâches dues">
            {d.tasks.length === 0 ? (
              <Empty>Aucune tâche due aujourd'hui.</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {d.tasks.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span>
                      {t.overdue ? <span className="font-medium text-red-800">En retard · </span> : null}
                      <DateTime iso={t.due_at} /> — {t.title}{" "}
                      {t.company_id && (
                        <Link className="text-accent-700 underline" to={`/prospects/${t.company_id}`}>
                          {t.trade_name || t.legal_name}
                        </Link>
                      )}{" "}
                      <DemoBadge isDemo={t.is_demo} />
                    </span>
                    <TaskRowActions task={t} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
      <Dialog open={!!logFor} title={`Résultat — ${logFor?.company.trade_name || logFor?.company.legal_name || ""}`} onClose={() => setLogFor(null)}>
        {logFor && <ActivityForm companyId={logFor.company.id} defaultType="CALL" onDone={() => setLogFor(null)} />}
      </Dialog>
    </>
  );
}
