import { LABELS, shiftDay, torontoDay } from "@rwp/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { get, qs } from "../api";
import { Card, ErrorBox, Loading, Money, PageTitle, Pct, Stat, TextInput, Button, microsToCad } from "../components/ui";
import { useScope } from "../scope";

type R = Record<string, any>;

export function Reports() {
  const { scope } = useScope();
  const today = torontoDay(new Date().toISOString());
  const [range, setRange] = useState({ from: shiftDay(today, -30), to: today });
  const [draft, setDraft] = useState(range);
  const q = useQuery({ queryKey: ["reports", scope, range], queryFn: () => get<R>(`/reports${qs({ scope, ...range })}`) });
  const d = q.data?.data;
  return (
    <>
      <PageTitle subtitle="Indicateurs calculés côté serveur à partir des événements, avec numérateur, dénominateur et définition. Aucun KPI estimé.">Rapports {scope === "demo" ? "— démo" : ""}</PageTitle>
      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setRange(draft);
        }}
      >
        <TextInput label="Du" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} required />
        <TextInput label="Au" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} required />
        <div className="mb-3">
          <Button type="submit" variant="primary">
            Appliquer
          </Button>
        </div>
      </form>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {d && (
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Période {d.period.from} → {d.period.to} ({d.period.timezone}) · MRR au {d.period.mrrAt}
          </p>
          <Card title="Qualité des données">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Importées (période)" value={d.dataQuality.imported} />
              <Stat label="Vérifiées (période)" value={d.dataQuality.verifiedInPeriod} />
              <Stat label="Sans site (validé)" value={d.dataQuality.noSiteValidated} />
              <Stat label="Sans site (non validé)" value={d.dataQuality.noSiteUnvalidated} />
              <Stat label="Sites officiels validés" value={d.dataQuality.officialSites} />
              <Stat label="Erreurs web" value={d.dataQuality.webErrors} />
              <Stat label="Revues en attente" value={d.dataQuality.pendingReview} />
            </div>
            <ul className="mt-3 space-y-1 text-sm">
              <li>
                Couverture : <Pct v={d.dataQuality.coverage} /> <span className="text-xs text-slate-600">— {d.dataQuality.coverage.definition}</span>
              </li>
              <li>
                Faux positifs : <Pct v={d.dataQuality.falsePositiveRate} /> <span className="text-xs text-slate-600">— {d.dataQuality.falsePositiveRate.definition}</span>
              </li>
            </ul>
          </Card>
          <Card title={`Conversion (cohorte de ${d.funnel.cohortSize} opportunité(s) créées dans la période)`}>
            <ol className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              {d.funnel.stages.map((s: R) => (
                <li key={s.stage} className="rounded bg-slate-50 p-2">
                  <div className="text-xs text-slate-600">{(LABELS.stage as Record<string, string>)[s.stage]}</div>
                  <div className="text-lg font-semibold">{s.reached}</div>
                </li>
              ))}
            </ol>
            <ul className="space-y-1 text-sm">
              <li>
                Taux de réponse : <Pct v={d.funnel.responseRate} />
              </li>
              <li>
                Taux de signature : <Pct v={d.funnel.signRate} />
              </li>
              <li>
                Conversion des propositions : <Pct v={d.funnel.proposalConversion} />
              </li>
              <li>Délai médian de signature : {d.funnel.medianDaysToSign === null ? "n.d." : `${d.funnel.medianDaysToSign.toFixed(1)} jours`}</li>
            </ul>
            {d.byTrade?.length > 0 && (
              <p className="mt-2 text-xs text-slate-700">
                Par métier : {d.byTrade.map((t: R) => `${t.key} ${t.won}/${t.contacted}/${t.opportunities}`).join(" · ")} (gagnées/contactées/opportunités)
              </p>
            )}
          </Card>
          <Card title="Activité">
            <p className="text-sm">
              Tâches faites : {d.activity.tasksDone} · en retard : {d.activity.tasksOverdue}
            </p>
            <ul className="mt-1 text-sm">
              {d.activity.byType.map((a: R) => (
                <li key={a.type}>
                  {(LABELS.activityType as Record<string, string>)[a.type] ?? a.type} : {a.n}
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Ventes">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Stat label="Ponctuel signé (période)" value={<Money cents={d.revenue.signedOneTimeCents} />} />
              <Stat label="MRR" value={<Money cents={d.revenue.mrrCents} />} />
              <Stat label="ARR (MRR × 12)" value={<Money cents={d.revenue.arrCents} />} />
            </div>
            <p className="mt-2 text-xs text-slate-600">{d.revenue.note}</p>
          </Card>
          <Card title="Dépenses API">
            <p className="text-sm">
              Coût enregistré : {microsToCad(d.costs.apiMicros)} · par prospect vérifié : {d.costs.perVerifiedProspectMicros == null ? "n.d." : microsToCad(d.costs.perVerifiedProspectMicros)}
            </p>
            <p className="text-xs text-slate-600">{d.costs.definition}. Les coûts ne sont pas ventilés réel/démo : le mode démo n'engage aucune dépense.</p>
          </Card>
        </div>
      )}
    </>
  );
}
