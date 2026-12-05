import { LABELS } from "@rwp/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { get, qs } from "../api";
import { Card, DateTime, Empty, ErrorBox, Loading, Money, Notice, PageTitle, Stat, microsToCad } from "../components/ui";
import { useScope } from "../scope";

interface Dash {
  companies: { total: number; verified: number; openReviews: number; excluded: number; queueCandidates: number };
  webStatus: { web_status: string; web_status_validated: number; n: number }[];
  lastImport: { id: string; status: string; started_at: string; finished_at: string | null; source_date: string | null; snapshot_type: string; counters: Record<string, number> } | null;
  funnel: { stage: string; n: number }[];
  tasks: { dueToday: { id: string; title: string; due_at: string; company_id: string | null; legal_name: string | null; trade_name: string | null }[]; overdue: number };
  revenue: { oneTimeSignedThisMonthCents: number; mrrCents: number; arrCents: number; note: string };
  jobs: { active: number; monthSpendMicros: number };
  generatedAt: string;
}

export const COUNTER_LABELS: Record<string, string> = {
  rows: "Lignes traitées",
  created: "Créées",
  updated: "Mises à jour",
  unchanged: "Inchangées",
  conflicts: "Conflits d'identifiants",
  homonyms: "Homonymes en revue",
  errors: "Erreurs",
  suppressedOnImport: "Exclusions maintenues",
  markedToVerify: "Licences à vérifier",
};

export function Dashboard() {
  const { scope } = useScope();
  const q = useQuery({ queryKey: ["dashboard", scope], queryFn: () => get<Dash>(`/dashboard${qs({ scope })}`) });
  const d = q.data?.data;
  return (
    <>
      <PageTitle subtitle={d ? <>Calculé le <DateTime iso={d.generatedAt} /> (heure de Toronto)</> : undefined}>Tableau de bord {scope === "demo" ? "— démo" : ""}</PageTitle>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {d && (
        <div className="space-y-4">
          {d.companies.total === 0 && (
            <Notice>
              Aucune entreprise {scope === "demo" ? "de démonstration" : "réelle"}.{" "}
              {scope === "real" ? (
                <>
                  Importez un fichier autorisé (<Link className="underline" to="/imports">Imports</Link>) ou <Link className="underline" to="/prospects?new=1">ajoutez une entreprise manuellement</Link>.
                </>
              ) : (
                <>Chargez les données démo avec <code>npm run seed</code>.</>
              )}
            </Notice>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Entreprises" value={d.companies.total} />
            <Stat label="Vérifiées" value={d.companies.verified} />
            <Stat label="Revues ouvertes" value={d.companies.openReviews} />
            <Stat label="Exclusions globales" value={d.companies.excluded} />
            <Stat label="Admissibles à la file" value={d.companies.queueCandidates} hint="Vérifiées, score définitif, non exclues" />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Dernier import">
              {d.lastImport ? (
                <dl className="grid grid-cols-2 gap-1 text-sm">
                  <dt className="text-slate-600">État</dt>
                  <dd>{d.lastImport.status}</dd>
                  <dt className="text-slate-600">Type</dt>
                  <dd>{d.lastImport.snapshot_type === "FULL" ? "Instantané complet" : "Partiel"}</dd>
                  <dt className="text-slate-600">Date de la source</dt>
                  <dd>{d.lastImport.source_date ?? "inconnue"}</dd>
                  <dt className="text-slate-600">Démarré</dt>
                  <dd>
                    <DateTime iso={d.lastImport.started_at} />
                  </dd>
                  {Object.entries(d.lastImport.counters).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-slate-600">{COUNTER_LABELS[k] ?? k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <Empty>Aucun import.</Empty>
              )}
            </Card>
            <Card title="Présence web">
              {d.webStatus.length ? (
                <ul className="space-y-1 text-sm">
                  {d.webStatus.map((w) => (
                    <li key={w.web_status + w.web_status_validated} className="flex justify-between">
                      <span>
                        {(LABELS.webStatus as Record<string, string>)[w.web_status]} {w.web_status !== "UNCHECKED" && (w.web_status_validated ? "(validé)" : "(non validé)")}
                      </span>
                      <span className="font-medium">{w.n}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>Aucune donnée.</Empty>
              )}
            </Card>
            <Card title="Tâches dues aujourd'hui" actions={<Link className="text-sm text-accent-700 underline" to="/tasks">Toutes les tâches</Link>}>
              {d.tasks.overdue > 0 && <p className="mb-2 text-sm font-medium text-red-800">{d.tasks.overdue} tâche(s) en retard</p>}
              {d.tasks.dueToday.length ? (
                <ul className="space-y-1 text-sm">
                  {d.tasks.dueToday.map((t) => (
                    <li key={t.id}>
                      <DateTime iso={t.due_at} /> — {t.title}
                      {t.company_id && (
                        <>
                          {" "}
                          · <Link className="text-accent-700 underline" to={`/prospects/${t.company_id}`}>{t.trade_name || t.legal_name}</Link>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>Aucune tâche due.</Empty>
              )}
            </Card>
            <Card title="Funnel (opportunités par étape)">
              {d.funnel.length ? (
                <ul className="space-y-1 text-sm">
                  {d.funnel.map((f) => (
                    <li key={f.stage} className="flex justify-between">
                      <span>{(LABELS.stage as Record<string, string>)[f.stage]}</span>
                      <span className="font-medium">{f.n}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>Aucune opportunité.</Empty>
              )}
            </Card>
          </div>
          <Card title="Revenus contractuels">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Stat label="Ponctuel signé ce mois" value={<Money cents={d.revenue.oneTimeSignedThisMonthCents} />} />
              <Stat label="MRR actif" value={<Money cents={d.revenue.mrrCents} />} />
              <Stat label="ARR (MRR × 12)" value={<Money cents={d.revenue.arrCents} />} />
            </div>
            <p className="mt-2 text-xs text-slate-600">{d.revenue.note}</p>
          </Card>
          <Card title="Traitements">
            <p className="text-sm">
              {d.jobs.active} traitement(s) actif(s) · Dépense API du mois : {microsToCad(d.jobs.monthSpendMicros)}
            </p>
          </Card>
        </div>
      )}
    </>
  );
}
