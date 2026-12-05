import { CONFIDENCES, LABELS, PERMISSION_BASES, PERMISSION_STATUSES, TRADES, WEB_STATUSES, formatPhone } from "@rwp/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { get, send } from "../api";
import { ActivityForm, CHANNEL_LABEL } from "../components/ActivityForm";
import { useMe } from "../components/Layout";
import { Badge, Button, Card, Checkbox, DateTime, DemoBadge, Dialog, Empty, ErrorBox, Loading, Notice, PageTitle, PriorityBadge, Select, TextArea, TextInput, WebStatusBadge, cx, safeHref } from "../components/ui";
import { NewTaskForm, TaskRowActions } from "./Tasks";
import { OpportunityPanel } from "./Pipeline";

type R = Record<string, any>;
interface Detail {
  company: R;
  licenses: R[];
  categories: R[];
  externalIds: R[];
  domains: R[];
  observations: R[];
  contacts: R[];
  permissions: R[];
  suppressions: R[];
  audits: R[];
  latestAudit: { method: string; status: string; errorCode?: string | null; checks: R[]; pages: R[]; http?: R; robots?: R } | null;
  score: (R & { lines: R[]; components: Record<string, number>; provisional: boolean; provisionalReasons: string[]; evidenceCoverage: number; calculatedAt: string }) | null;
  opportunities: R[];
  opportunityEvents: R[];
  activities: R[];
  tasks: R[];
  proposals: R[];
  reviews: R[];
  eligibility: { phone: { allowed: boolean; reasons: string[] }; email: { allowed: boolean; reasons: string[] }; queue: { eligible: boolean; reasons: string[] } };
  searchQueries: { query: string; links: { label: string; url: string }[] }[];
}

const CHECK_TONE: Record<string, "green" | "red" | "slate" | "amber"> = { PASS: "green", FAIL: "red", UNKNOWN: "amber", NOT_APPLICABLE: "slate" };
const BASIS_LABEL: Record<string, string> = {
  EXPRESS_CONSENT: "Consentement exprès",
  IMPLIED_PUBLISHED: "Implicite — adresse publiée",
  IMPLIED_BUSINESS_RELATIONSHIP: "Implicite — relation d'affaires",
  B2B_PHONE_EXEMPTION_REVIEWED: "Appel B2B — exemption revue",
  OTHER_DOCUMENTED: "Autre (documenté)",
};
const tabs = ["Synthèse", "Présence web", "Audit et score", "Contacts et conformité", "CRM", "Historique"] as const;

export function ProspectDetail() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: ["company", id], queryFn: () => get<Detail>(`/companies/${id}`) });
  const [tab, setTab] = useState<(typeof tabs)[number]>("Synthèse");
  const d = q.data?.data;
  if (q.isLoading) return <Loading />;
  if (q.error || !d) return <ErrorBox error={q.error ?? new Error("Introuvable")} onRetry={() => q.refetch()} />;
  const c = d.company;
  const excluded = d.suppressions.some((s) => s.active && s.channel === "ALL");
  const staleAudit = d.audits[0]?.expires_at && Date.parse(d.audits[0].expires_at) < Date.now();
  return (
    <>
      <PageTitle
        subtitle={
          <>
            {c.trade_name ? `${c.legal_name} · ` : ""}
            {c.municipality ?? "Municipalité inconnue"} {c.region ? `(${c.region})` : ""} · {c.primary_trade ? (TRADES[c.primary_trade] ?? c.primary_trade) : "métier inconnu"}
          </>
        }
        actions={
          <span className="flex flex-wrap items-center gap-2">
            <DemoBadge isDemo={c.is_demo} />
            <WebStatusBadge status={c.web_status} validated={c.web_status_validated} confidence={c.web_confidence} />
            <PriorityBadge priority={c.priority} score={c.score_current} provisional={c.score_provisional} />
          </span>
        }
      >
        {c.trade_name || c.legal_name}
      </PageTitle>
      <div className="mb-4 space-y-2" aria-label="Risques et qualité">
        {excluded && <Notice tone="warn">Exclusion globale active : aucune action de prospection n'est possible.</Notice>}
        {c.license_doubtful ? <Notice tone="warn">Licence douteuse : à vérifier avant tout contact.</Notice> : null}
        {d.reviews.some((r) => r.status === "OPEN") && <Notice tone="warn">Revue ouverte ({d.reviews.filter((r) => r.status === "OPEN").map((r) => r.kind).join(", ")}). Aucune fusion automatique.</Notice>}
        {d.score?.provisional && <Notice>Score provisoire : {d.score.provisionalReasons.join(" ; ")}</Notice>}
        {staleAudit && <Notice>Audit périmé (plus de 90 jours) : relancer avant d'utiliser ses constats.</Notice>}
        {c.web_status === "NO_SITE_FOUND" && !c.web_status_validated && <Notice>Aucun site identifié par la recherche, mais non validé : ne jamais affirmer l'absence de site.</Notice>}
        {!c.verified_at && <Notice>Fiche non vérifiée : validez-la avant de l'ajouter à la file du jour.</Notice>}
      </div>
      <div role="tablist" aria-label="Sections de la fiche" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cx("min-h-10 rounded-t-md px-3 py-2 text-sm", tab === t ? "border border-b-white border-slate-200 bg-white font-semibold text-nuit-900" : "text-slate-700 hover:bg-slate-100")}
          >
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={tab}>
        {tab === "Synthèse" && <Summary d={d} />}
        {tab === "Présence web" && <WebPresence d={d} />}
        {tab === "Audit et score" && <AuditScore d={d} />}
        {tab === "Contacts et conformité" && <Compliance d={d} />}
        {tab === "CRM" && <Crm d={d} />}
        {tab === "Historique" && <History d={d} />}
      </div>
    </>
  );
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

function Dl({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-slate-600">{k}</dt>
          <dd>{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

const tri = (v: unknown) => (v === 1 || v === true ? "Oui (confirmé)" : v === 0 || v === false ? "Non (confirmé)" : "Inconnu");

function Summary({ d }: { d: Detail }) {
  const c = d.company;
  const [editing, setEditing] = useState(false);
  const me = useMe();
  const nav = useNavigate();
  const inval = useInvalidate();
  const del = useMutation({ mutationFn: () => send("DELETE", `/companies/${c.id}`), onSuccess: () => nav("/prospects") });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Profil" actions={<Button onClick={() => setEditing(true)}>Corriger</Button>}>
        <Dl
          items={[
            ["Nom légal", c.legal_name],
            ["Nom commercial", c.trade_name],
            ["Municipalité", c.municipality],
            ["Région", c.region],
            ["Préfixe postal", c.postal_prefix],
            ["Métier", c.primary_trade ? (TRADES[c.primary_trade] ?? c.primary_trade) : null],
            ["Origine", c.origin],
            ["Clientèle résidentielle", tri(c.residential_confirmed)],
            ["Projet récent", tri(c.recent_project_confirmed)],
            ["Activité récente", tri(c.recent_activity_confirmed)],
            ["Vérifiée", c.verified_at ? <DateTime iso={c.verified_at} /> : "Non"],
            ["Notes", c.notes ? <span className="whitespace-pre-wrap">{c.notes}</span> : null],
          ]}
        />
      </Card>
      <Card title="Licences et identifiants">
        {d.licenses.length === 0 ? (
          <Empty>Aucune licence enregistrée.</Empty>
        ) : (
          <ul className="space-y-2 text-sm">
            {d.licenses.map((l) => (
              <li key={l.id}>
                <span className="font-mono">{l.rbq_number}</span>{" "}
                <Badge tone={l.source_status === "ACTIVE" ? "green" : l.source_status === "TO_VERIFY" ? "amber" : "slate"}>{l.source_status === "ACTIVE" ? "présente au dernier instantané" : l.source_status === "TO_VERIFY" ? "à vérifier" : "saisie manuelle"}</Badge>
                <div className="text-xs text-slate-600">
                  Vu le <DateTime iso={l.last_seen_at} /> {l.source_label ? `· ${l.source_label}` : ""}
                </div>
                <ul className="ml-4 list-disc text-xs">
                  {d.categories
                    .filter((x) => x.license_id === l.id)
                    .map((x) => (
                      <li key={x.code}>
                        {x.code} {x.label ? `— ${x.label}` : ""}
                      </li>
                    ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
        {d.externalIds.length > 0 && (
          <p className="mt-2 text-sm">
            Identifiants : {d.externalIds.map((e) => `${e.kind} ${e.value_source ?? e.value_normalized}`).join(" · ")}
          </p>
        )}
      </Card>
      <Card title="Revues">
        {d.reviews.length === 0 ? <Empty>Aucune revue.</Empty> : <Reviews reviews={d.reviews} />}
      </Card>
      <Card title="Admissibilité">
        <Elig label="File du jour" ok={d.eligibility.queue.eligible} reasons={d.eligibility.queue.reasons} />
        <Elig label="Appel" ok={d.eligibility.phone.allowed} reasons={d.eligibility.phone.reasons} />
        <Elig label="Courriel" ok={d.eligibility.email.allowed} reasons={d.eligibility.email.reasons} />
      </Card>
      {me.data?.data.role === "ADMIN" && (
        <Card title="Suppression (purge)">
          <p className="mb-2 text-sm text-slate-700">Supprime la fiche et ses données liées. Une exclusion active est conservée sous forme hachée pour empêcher la réactivation.</p>
          <ErrorBox error={del.error} />
          <Button
            variant="danger"
            busy={del.isPending}
            onClick={() => {
              if (confirm("Supprimer définitivement cette fiche ?")) del.mutate();
            }}
          >
            Supprimer la fiche
          </Button>
        </Card>
      )}
      <Dialog open={editing} title="Correction manuelle" onClose={() => setEditing(false)}>
        <EditForm
          c={c}
          onDone={() => {
            setEditing(false);
            inval();
          }}
        />
      </Dialog>
    </div>
  );
}

function Elig({ label, ok, reasons }: { label: string; ok: boolean; reasons: string[] }) {
  return (
    <div className="mb-2 text-sm">
      <span className="font-medium">{label} : </span>
      {ok ? <Badge tone="green">admissible</Badge> : <Badge tone="red">bloqué</Badge>}
      {!ok && reasons.length > 0 && (
        <ul className="ml-4 list-disc text-xs text-slate-700">
          {reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Reviews({ reviews }: { reviews: R[] }) {
  const inval = useInvalidate();
  const [note, setNote] = useState("");
  const m = useMutation({ mutationFn: (v: { id: string; status: string }) => send("PATCH", `/reviews/${v.id}`, { status: v.status, note }), onSuccess: inval });
  return (
    <ul className="space-y-3 text-sm">
      {reviews.map((r) => (
        <li key={r.id} className="rounded border border-slate-200 p-2">
          <Badge tone={r.status === "OPEN" ? "amber" : "slate"}>{r.kind}</Badge> <DateTime iso={r.created_at} />
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-xs text-slate-700">{r.detail_json}</pre>
          {r.related_company_id && (
            <Link className="text-accent-700 underline" to={`/prospects/${r.related_company_id}`}>
              Voir la fiche liée
            </Link>
          )}
          {r.status === "OPEN" ? (
            <div className="mt-2">
              <TextInput label="Note de décision" value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex gap-2">
                <Button disabled={!note.trim()} onClick={() => m.mutate({ id: r.id, status: "RESOLVED" })}>
                  Résolue
                </Button>
                <Button variant="ghost" disabled={!note.trim()} onClick={() => m.mutate({ id: r.id, status: "DISMISSED" })}>
                  Écarter
                </Button>
              </div>
              <ErrorBox error={m.error} />
            </div>
          ) : (
            <p className="text-xs">Décision : {r.resolution_note}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

const triOptions = [
  { value: "", label: "Inconnu" },
  { value: "true", label: "Oui (confirmé)" },
  { value: "false", label: "Non (confirmé)" },
];
const triVal = (v: unknown) => (v === 1 ? "true" : v === 0 ? "false" : "");
const triOut = (v: string) => (v === "" ? null : v === "true");

function EditForm({ c, onDone }: { c: R; onDone: () => void }) {
  const [v, setV] = useState({
    reason: "",
    tradeName: c.trade_name ?? "",
    municipality: c.municipality ?? "",
    region: c.region ?? "",
    primaryTrade: c.primary_trade ?? "",
    notes: c.notes ?? "",
    residential: triVal(c.residential_confirmed),
    recentProject: triVal(c.recent_project_confirmed),
    recentActivity: triVal(c.recent_activity_confirmed),
    majorDefect: triVal(c.major_defect_confirmed),
    licenseDoubtful: !!c.license_doubtful,
    verified: !!c.verified_at,
    webStatus: c.web_status,
    webStatusValidated: !!c.web_status_validated,
    webConfidence: c.web_confidence ?? "LOW",
    webConfidenceReason: c.web_confidence_reason ?? "",
  });
  const m = useMutation({
    mutationFn: () =>
      send("PATCH", `/companies/${c.id}`, {
        version: c.version,
        reason: v.reason,
        tradeName: v.tradeName || null,
        municipality: v.municipality || null,
        region: v.region || null,
        primaryTrade: v.primaryTrade || null,
        notes: v.notes || null,
        residentialConfirmed: triOut(v.residential),
        recentProjectConfirmed: triOut(v.recentProject),
        recentActivityConfirmed: triOut(v.recentActivity),
        majorDefectConfirmed: triOut(v.majorDefect),
        licenseDoubtful: v.licenseDoubtful,
        verified: v.verified,
        webStatus: v.webStatus,
        webStatusValidated: v.webStatusValidated,
        webConfidence: v.webConfidence,
        webConfidenceReason: v.webConfidenceReason || null,
      }),
    onSuccess: onDone,
  });
  const s = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <TextInput label="Motif de la correction (obligatoire)" value={v.reason} onChange={s("reason")} required maxLength={500} />
      <TextInput label="Nom commercial" value={v.tradeName} onChange={s("tradeName")} />
      <div className="grid gap-x-3 sm:grid-cols-2">
        <TextInput label="Municipalité" value={v.municipality} onChange={s("municipality")} />
        <TextInput label="Région" value={v.region} onChange={s("region")} />
      </div>
      <Select label="Métier" value={v.primaryTrade} onChange={s("primaryTrade")} options={[{ value: "", label: "Inconnu" }, ...Object.entries(TRADES).map(([value, label]) => ({ value, label }))]} />
      <div className="grid gap-x-3 sm:grid-cols-2">
        <Select label="Clientèle résidentielle" value={v.residential} onChange={s("residential")} options={triOptions} />
        <Select label="Projet récent" value={v.recentProject} onChange={s("recentProject")} options={triOptions} />
        <Select label="Activité récente" value={v.recentActivity} onChange={s("recentActivity")} options={triOptions} />
        <Select label="Défaut majeur du site (revue manuelle)" value={v.majorDefect} onChange={s("majorDefect")} options={triOptions} />
      </div>
      <fieldset className="mb-3 rounded border border-slate-200 p-2">
        <legend className="px-1 text-sm font-medium">Statut web (validation humaine)</legend>
        <Select label="Statut" value={v.webStatus} onChange={s("webStatus")} options={WEB_STATUSES.map((w) => ({ value: w, label: LABELS.webStatus[w] }))} />
        <Checkbox label="Je valide ce statut après vérification" checked={v.webStatusValidated} onChange={(e) => setV({ ...v, webStatusValidated: e.target.checked })} />
        <Select label="Confiance" value={v.webConfidence} onChange={s("webConfidence")} options={CONFIDENCES.map((x) => ({ value: x, label: { LOW: "Faible", MEDIUM: "Moyenne", HIGH: "Élevée" }[x] }))} />
        <TextInput label="Justification de la confiance" value={v.webConfidenceReason} onChange={s("webConfidenceReason")} />
      </fieldset>
      <TextArea label="Notes" value={v.notes} onChange={s("notes")} />
      <Checkbox label="Licence douteuse" checked={v.licenseDoubtful} onChange={(e) => setV({ ...v, licenseDoubtful: e.target.checked })} />
      <Checkbox label="Fiche vérifiée par moi" checked={v.verified} onChange={(e) => setV({ ...v, verified: e.target.checked })} />
      <ErrorBox error={m.error} />
      <Button type="submit" variant="primary" busy={m.isPending}>
        Enregistrer la correction
      </Button>
    </form>
  );
}

function WebPresence({ d }: { d: Detail }) {
  const c = d.company;
  const inval = useInvalidate();
  const nav = useNavigate();
  const [f, setF] = useState({ url: "", kind: "WEBSITE", evidenceNote: "", evidenceUrl: "", nameMatch: false, locationMatch: false, identifierMatch: false, phoneMatch: false, tradeMatch: false, criticalConflict: false });
  const [obs, setObs] = useState("");
  const propose = useMutation({
    mutationFn: (v: { action: string; domainId?: string; url?: string }) =>
      send<{ status: string; match: { score: number } }>("POST", `/companies/${c.id}/domains`, {
        url: v.url ?? f.url,
        kind: f.kind,
        evidenceNote: f.evidenceNote || "Décision manuelle",
        evidenceUrl: f.evidenceUrl || null,
        signals: { nameMatch: f.nameMatch, locationMatch: f.locationMatch, identifierMatch: f.identifierMatch, phoneMatch: f.phoneMatch, tradeMatch: f.tradeMatch, criticalConflict: f.criticalConflict },
        action: v.action,
        domainId: v.domainId,
      }),
    onSuccess: inval,
  });
  const note = useMutation({
    mutationFn: () => send("POST", `/companies/${c.id}/observations`, { type: "SEARCH_PERFORMED", value: obs, confidence: "MEDIUM", verified: true }),
    onSuccess: () => {
      setObs("");
      inval();
    },
  });
  const sig = (k: "nameMatch" | "locationMatch" | "identifierMatch" | "phoneMatch" | "tradeMatch" | "criticalConflict", label: string) => <Checkbox label={label} checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Recherche manuelle">
        <p className="mb-2 text-sm text-slate-700">Ouvrez les requêtes préparées, vérifiez vous-même les résultats et consignez vos constats. Aucun résultat n'est collecté automatiquement.</p>
        <ul className="space-y-2 text-sm">
          {d.searchQueries.map((s) => (
            <li key={s.query}>
              <code className="break-all">{s.query}</code>
              <div className="mt-1 flex flex-wrap gap-2">
                {s.links.map((l) => (
                  <a key={l.label} className="text-accent-700 underline" href={safeHref(l.url)} target="_blank" rel="noopener noreferrer nofollow">
                    {l.label} ↗
                  </a>
                ))}
              </div>
            </li>
          ))}
        </ul>
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            note.mutate();
          }}
        >
          <TextArea label="Constat de recherche (ex. « 3 requêtes, aucun site trouvé »)" value={obs} onChange={(e) => setObs(e.target.value)} required maxLength={1000} />
          <ErrorBox error={note.error} />
          <Button type="submit" busy={note.isPending}>
            Consigner
          </Button>
        </form>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => nav(`/jobs?kind=SEARCH&ids=${c.id}`)}>Préparer une recherche automatique</Button>
          <Button onClick={() => nav(`/jobs?kind=AUDIT&ids=${c.id}`)}>Préparer un audit</Button>
        </div>
      </Card>
      <Card title="Domaines et preuves">
        {d.domains.length === 0 ? (
          <Empty>Aucun domaine.</Empty>
        ) : (
          <ul className="space-y-3 text-sm">
            {d.domains.map((x) => (
              <li key={x.id} className="rounded border border-slate-200 p-2">
                <a className="break-all font-medium text-accent-700 underline" href={safeHref(x.normalized_url)} target="_blank" rel="noopener noreferrer nofollow">
                  {x.normalized_url} ↗
                </a>{" "}
                <Badge tone={x.status === "VALIDATED" ? "green" : x.status === "REJECTED" ? "red" : "amber"}>{x.status}</Badge> {x.kind === "SOCIAL" && <Badge>réseau social</Badge>}
                <div className="text-xs text-slate-700">
                  Correspondance : {x.match_score ?? "—"}/100 · Proposé par {x.proposed_by ?? "—"} · {x.verified_at ? <>validé le <DateTime iso={x.verified_at} /></> : <>mis à jour <DateTime iso={x.updated_at} /></>}
                </div>
                {x.evidence_note && <p className="text-xs">Preuve : {x.evidence_note}</p>}
                {x.evidence_url && (
                  <a className="text-xs text-accent-700 underline" href={safeHref(x.evidence_url)} target="_blank" rel="noopener noreferrer nofollow">
                    URL de preuve ↗
                  </a>
                )}
                {x.status !== "VALIDATED" && x.status !== "REJECTED" && (
                  <div className="mt-1 flex gap-2">
                    <Button onClick={() => propose.mutate({ action: "VALIDATE", domainId: x.id, url: x.normalized_url })} disabled={!f.evidenceNote.trim()} title="Renseignez la preuve et les signaux ci-dessous">
                      Valider
                    </Button>
                    <Button variant="ghost" onClick={() => propose.mutate({ action: "REJECT", domainId: x.id, url: x.normalized_url })}>
                      Rejeter
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Proposer ou valider un domaine" className="lg:col-span-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            propose.mutate({ action: (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ?? "PROPOSE" });
          }}
        >
          <div className="grid gap-x-3 sm:grid-cols-2">
            <TextInput label="URL" type="url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://" />
            <Select label="Type" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} options={[{ value: "WEBSITE", label: "Site web" }, { value: "SOCIAL", label: "Réseau social" }]} />
            <TextInput label="Preuve (ce qui confirme le lien)" value={f.evidenceNote} onChange={(e) => setF({ ...f, evidenceNote: e.target.value })} required maxLength={1000} hint="Ex. : numéro RBQ affiché en pied de page" />
            <TextInput label="URL de preuve" type="url" value={f.evidenceUrl} onChange={(e) => setF({ ...f, evidenceUrl: e.target.value })} />
          </div>
          <fieldset className="mb-2 grid gap-x-3 sm:grid-cols-3">
            <legend className="mb-1 text-sm font-medium">Signaux constatés</legend>
            {sig("nameMatch", "Nom concordant")}
            {sig("locationMatch", "Lieu concordant")}
            {sig("identifierMatch", "RBQ/NEQ affiché identique")}
            {sig("phoneMatch", "Téléphone identique")}
            {sig("tradeMatch", "Métier concordant")}
            {sig("criticalConflict", "Contradiction critique")}
          </fieldset>
          {propose.data && (
            <Notice tone="ok">
              Statut : {propose.data.data.status} · correspondance {propose.data.data.match.score}/100
            </Notice>
          )}
          <ErrorBox error={propose.error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" value="PROPOSE" busy={propose.isPending} disabled={!f.url}>
              Proposer (à revoir)
            </Button>
            <Button type="submit" value="VALIDATE" variant="primary" busy={propose.isPending} disabled={!f.url}>
              Valider comme site officiel
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function AuditScore({ d }: { d: Detail }) {
  const inval = useInvalidate();
  const recalc = useMutation({ mutationFn: () => send("POST", `/companies/${d.company.id}/recalculate`), onSuccess: inval });
  const a = d.latestAudit;
  const meta = d.audits[0];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Dernier audit (http-html-v1)">
        {!a ? (
          <Empty>Aucun audit. Un domaine officiel validé est requis.</Empty>
        ) : (
          <>
            <p className="mb-2 text-sm">
              État : <Badge tone={a.status === "COMPLETED" ? "green" : "amber"}>{a.status}</Badge> {a.errorCode && <Badge tone="red">{a.errorCode}</Badge>} · <DateTime iso={meta?.ended_at ?? meta?.started_at} /> · expire <DateTime iso={meta?.expires_at} /> {meta?.is_fixture ? <Badge tone="violet">fixture</Badge> : null}
            </p>
            <p className="mb-2 text-xs text-slate-600">Heuristiques HTML : indicateurs seulement, pas de mesure Lighthouse ni de jugement sur le design, le SEO ou la sécurité.</p>
            <ul className="divide-y divide-slate-100 text-sm">
              {a.checks.map((ch) => (
                <li key={ch.code} className="py-1.5">
                  <Badge tone={CHECK_TONE[ch.result]}>{(LABELS.checkResult as Record<string, string>)[ch.result]}</Badge> <span className="font-medium">{ch.label}</span>
                  <div className="text-xs text-slate-700">{ch.reason}</div>
                  {ch.evidenceUrl && <div className="break-all text-xs text-slate-500">Preuve : {ch.evidenceUrl}</div>}
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      <Card title="Score détaillé" actions={<Button onClick={() => recalc.mutate()} busy={recalc.isPending}>Recalculer</Button>}>
        <ErrorBox error={recalc.error} />
        {!d.score ? (
          <Empty>Score non calculé.</Empty>
        ) : (
          <>
            <p className="mb-2 text-sm">
              <PriorityBadge priority={d.score.priority} score={d.score.score} provisional={d.score.provisional} /> · règles v{d.score.version} · couverture des preuves {d.score.evidenceCoverage} % · calculé <DateTime iso={d.score.calculatedAt} />
            </p>
            <div className="mb-2 grid grid-cols-4 gap-2 text-center text-xs">
              {Object.entries({ need: "Besoin /50", fit: "Adéquation /25", activity: "Activité /15", reach: "Joignabilité /10" }).map(([k, l]) => (
                <div key={k} className="rounded bg-slate-50 p-2">
                  <div className="text-lg font-semibold">{d.score!.components[k]}</div>
                  {l}
                </div>
              ))}
            </div>
            <ul className="text-sm">
              {d.score.lines.map((l) => (
                <li key={l.code} className="flex justify-between border-b border-slate-100 py-1">
                  <span>
                    {l.label} {l.status === "UNKNOWN" && <Badge tone="amber">inconnu</Badge>}
                  </span>
                  <span className="font-mono">+{l.points}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </div>
  );
}

function Compliance({ d }: { d: Detail }) {
  const c = d.company;
  const inval = useInvalidate();
  const [ct, setCt] = useState({ type: "PHONE", value: "", label: "", businessVerified: true, evidenceUrl: "" });
  const [pm, setPm] = useState({ channel: "EMAIL", basis: "IMPLIED_PUBLISHED", evidenceRef: "", status: "VERIFIED", contactId: "", expiresAt: "" });
  const [sp, setSp] = useState({ channel: "ALL", reason: "", value: "" });
  const [draft, setDraft] = useState<R | null>(null);
  const addContact = useMutation({ mutationFn: () => send("POST", `/companies/${c.id}/contacts`, { ...ct, label: ct.label || null, evidenceUrl: ct.evidenceUrl || null }), onSuccess: () => (setCt({ ...ct, value: "" }), inval()) });
  const addPerm = useMutation({
    mutationFn: () => send("POST", `/companies/${c.id}/permissions`, { channel: pm.channel, basis: pm.basis, evidenceRef: pm.evidenceRef, status: pm.status, contactId: pm.contactId || null, expiresAt: pm.expiresAt ? new Date(pm.expiresAt).toISOString() : null }),
    onSuccess: inval,
  });
  const addSupp = useMutation({ mutationFn: () => send("POST", `/companies/${c.id}/suppressions`, { channel: sp.channel, reason: sp.reason, value: sp.value || null }), onSuccess: () => (setSp({ channel: "ALL", reason: "", value: "" }), inval()) });
  const mkDraft = useMutation({ mutationFn: (channel: string) => send<R>("POST", `/companies/${c.id}/draft`, { channel }), onSuccess: (r) => setDraft(r.data) });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Contacts d'entreprise">
        {d.contacts.length === 0 ? (
          <Empty>Aucun contact.</Empty>
        ) : (
          <ul className="mb-3 space-y-1 text-sm">
            {d.contacts.map((x) => (
              <li key={x.id}>
                <Badge>{x.type}</Badge> {x.type === "PHONE" ? formatPhone(x.value_normalized) : x.value_normalized} {x.label && `(${x.label})`} {x.business_verified ? <Badge tone="green">professionnel vérifié</Badge> : <Badge tone="amber">non vérifié</Badge>} {x.status !== "ACTIVE" && <Badge tone="red">{x.status}</Badge>}
              </li>
            ))}
          </ul>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addContact.mutate();
          }}
        >
          <Notice>Uniquement des coordonnées d'entreprise publiques (courriel générique : info@, contact@…). Aucune adresse personnelle.</Notice>
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Select label="Type" value={ct.type} onChange={(e) => setCt({ ...ct, type: e.target.value })} options={[{ value: "PHONE", label: "Téléphone" }, { value: "EMAIL", label: "Courriel" }, { value: "FORM", label: "Formulaire (URL)" }]} />
            <TextInput label="Valeur" value={ct.value} onChange={(e) => setCt({ ...ct, value: e.target.value })} required maxLength={320} />
            <TextInput label="Libellé" value={ct.label} onChange={(e) => setCt({ ...ct, label: e.target.value })} />
            <TextInput label="URL de preuve" type="url" value={ct.evidenceUrl} onChange={(e) => setCt({ ...ct, evidenceUrl: e.target.value })} />
          </div>
          <Checkbox label="Coordonnée professionnelle vérifiée" checked={ct.businessVerified} onChange={(e) => setCt({ ...ct, businessVerified: e.target.checked })} />
          <ErrorBox error={addContact.error} />
          <Button type="submit" busy={addContact.isPending}>
            Ajouter
          </Button>
        </form>
      </Card>
      <Card title="Consentement / base légale">
        {d.permissions.length === 0 ? (
          <Empty>Aucune base documentée : le courriel de prospection est interdit.</Empty>
        ) : (
          <ul className="mb-3 space-y-1 text-sm">
            {d.permissions.map((p) => (
              <li key={p.id}>
                <Badge>{p.channel}</Badge> {BASIS_LABEL[p.basis] ?? p.basis} · <Badge tone={p.effective_status === "VERIFIED" ? "green" : "red"}>{p.effective_status}</Badge> · expire <DateTime iso={p.expires_at} />
                <div className="text-xs text-slate-600">Preuve : {p.evidence_ref}</div>
              </li>
            ))}
          </ul>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addPerm.mutate();
          }}
        >
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Select label="Canal" value={pm.channel} onChange={(e) => setPm({ ...pm, channel: e.target.value })} options={[{ value: "EMAIL", label: "Courriel" }, { value: "PHONE", label: "Téléphone" }]} />
            <Select label="Base" value={pm.basis} onChange={(e) => setPm({ ...pm, basis: e.target.value })} options={PERMISSION_BASES.map((b) => ({ value: b, label: BASIS_LABEL[b] ?? b }))} />
            <Select label="Statut" value={pm.status} onChange={(e) => setPm({ ...pm, status: e.target.value })} options={PERMISSION_STATUSES.map((s) => ({ value: s, label: s }))} />
            <Select label="Contact visé" value={pm.contactId} onChange={(e) => setPm({ ...pm, contactId: e.target.value })} options={[{ value: "", label: "— aucun —" }, ...d.contacts.map((x) => ({ value: x.id, label: `${x.type} ${x.value_normalized}` }))]} />
            <TextInput label="Expiration" type="date" value={pm.expiresAt} onChange={(e) => setPm({ ...pm, expiresAt: e.target.value })} />
          </div>
          <TextInput label="Référence de preuve (où, quand, comment)" value={pm.evidenceRef} onChange={(e) => setPm({ ...pm, evidenceRef: e.target.value })} required maxLength={1000} />
          <ErrorBox error={addPerm.error} />
          <Button type="submit" busy={addPerm.isPending}>
            Enregistrer la base
          </Button>
        </form>
      </Card>
      <Card title="Exclusions">
        {d.suppressions.length === 0 ? (
          <Empty>Aucune exclusion.</Empty>
        ) : (
          <ul className="mb-3 space-y-1 text-sm">
            {d.suppressions.map((s) => (
              <li key={s.id}>
                <Badge tone="red">{s.channel === "ALL" ? "Globale" : s.channel}</Badge> {s.reason} · <DateTime iso={s.created_at} /> {s.value_based ? "(valeur hachée)" : ""}
              </li>
            ))}
          </ul>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (confirm("Appliquer l'exclusion immédiatement ? Les tâches ouvertes seront annulées.")) addSupp.mutate();
          }}
        >
          <Select label="Portée" value={sp.channel} onChange={(e) => setSp({ ...sp, channel: e.target.value })} options={[{ value: "ALL", label: "Globale (tous canaux)" }, { value: "PHONE", label: "Téléphone" }, { value: "EMAIL", label: "Courriel" }]} />
          <TextInput label="Motif" value={sp.reason} onChange={(e) => setSp({ ...sp, reason: e.target.value })} required maxLength={500} />
          <TextInput label="Valeur à bloquer (facultatif, stockée hachée)" value={sp.value} onChange={(e) => setSp({ ...sp, value: e.target.value })} />
          <ErrorBox error={addSupp.error} />
          <Button type="submit" variant="danger" busy={addSupp.isPending}>
            Exclure
          </Button>
        </form>
      </Card>
      <Card title="Brouillons à copier">
        <p className="mb-2 text-sm text-slate-700">L'application n'envoie rien. Les brouillons n'utilisent que des constats vérifiés.</p>
        <div className="flex gap-2">
          <Button onClick={() => mkDraft.mutate("PHONE")} disabled={!d.eligibility.phone.allowed}>
            Script d'appel
          </Button>
          <Button onClick={() => mkDraft.mutate("EMAIL")} disabled={!d.eligibility.email.allowed} title={d.eligibility.email.allowed ? undefined : d.eligibility.email.reasons.join(" ")}>
            Brouillon de courriel
          </Button>
        </div>
        <ErrorBox error={mkDraft.error} />
        {draft && (
          <div className="mt-3 rounded bg-slate-50 p-3 text-sm">
            {draft.channel === "PHONE" ? (
              <p className="whitespace-pre-wrap">{draft.script.full}</p>
            ) : (
              <>
                <p className="font-medium">Objet : {draft.subject}</p>
                <p className="mt-2 whitespace-pre-wrap">{draft.body}</p>
              </>
            )}
            <Button className="mt-2" onClick={() => navigator.clipboard?.writeText(draft.channel === "PHONE" ? draft.script.full : `${draft.subject}\n\n${draft.body}`)}>
              Copier
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function Crm({ d }: { d: Detail }) {
  const c = d.company;
  const inval = useInvalidate();
  const [logOpen, setLogOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const open = d.opportunities.find((o) => o.stage !== "WON" && o.stage !== "LOST");
  // Opportunité affichée : l'active, sinon la plus récente (ex. gagnée ou perdue).
  const current = open ?? d.opportunities[0];
  const history = d.opportunities.filter((o) => o !== current);
  const create = useMutation({ mutationFn: () => send("POST", "/opportunities", { companyId: c.id }), onSuccess: inval });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Opportunité" className="lg:col-span-2">
        {current ? (
          <OpportunityPanel opp={{ ...current, legal_name: c.legal_name, trade_name: c.trade_name, is_demo: c.is_demo }} />
        ) : (
          <Empty>Aucune opportunité.</Empty>
        )}
        {!open && (
          <>
            <ErrorBox error={create.error} />
            <Button className="mt-3" variant="primary" onClick={() => create.mutate()} busy={create.isPending}>
              Créer une nouvelle opportunité
            </Button>
          </>
        )}
        {history.length > 0 && (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer">Opportunités historiques ({history.length})</summary>
            <ul>
              {history.map((o) => (
                <li key={o.id} className="mt-2">
                  créée <DateTime iso={o.created_at} /> {o.loss_reason && `· motif : ${o.loss_reason}`}
                  <OpportunityPanel opp={{ ...o, legal_name: c.legal_name, trade_name: c.trade_name, is_demo: c.is_demo }} compact />
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>
      <Card title="Activités" actions={<Button onClick={() => setLogOpen(true)}>Enregistrer une activité</Button>}>
        {d.activities.length === 0 ? (
          <Empty>Aucune activité.</Empty>
        ) : (
          <ul className="space-y-2 text-sm">
            {d.activities.map((a) => (
              <li key={a.id}>
                <DateTime iso={a.occurred_at} /> · <span className="font-medium">{(LABELS.activityType as Record<string, string>)[a.type] ?? a.type}</span>
                {a.result && <> · {(LABELS.activityResult as Record<string, string>)[a.result]}</>}
                {a.note && <p className="whitespace-pre-wrap text-slate-700">{a.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Tâches" actions={<Button onClick={() => setTaskOpen(true)}>Nouvelle tâche</Button>}>
        {d.tasks.length === 0 ? (
          <Empty>Aucune tâche.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {d.tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <DateTime iso={t.due_at} /> — {t.title} ({CHANNEL_LABEL[t.channel] ?? t.channel})
                </span>
                <TaskRowActions task={t} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog open={logOpen} title="Enregistrer une activité" onClose={() => setLogOpen(false)}>
        <ActivityForm companyId={c.id} opportunityId={open?.id} onDone={() => setLogOpen(false)} />
      </Dialog>
      <Dialog open={taskOpen} title="Nouvelle tâche" onClose={() => setTaskOpen(false)}>
        <NewTaskForm companyId={c.id} opportunityId={open?.id} onDone={() => setTaskOpen(false)} />
      </Dialog>
    </div>
  );
}

function History({ d }: { d: Detail }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Observations et preuves">
        {d.observations.length === 0 ? (
          <Empty>Aucune observation.</Empty>
        ) : (
          <ul className="space-y-1 text-sm">
            {d.observations.map((o) => (
              <li key={o.id} className={o.superseded_at ? "opacity-60" : undefined}>
                <DateTime iso={o.observed_at} /> · {o.type} {o.result && <Badge tone={CHECK_TONE[o.result]}>{o.result}</Badge>} · {o.method} · confiance {o.confidence} {o.verification_status === "VERIFIED" && <Badge tone="green">vérifié</Badge>}
                {o.superseded_at && <Badge>remplacé</Badge>}
                {o.reason && <div className="text-xs text-slate-700">{o.reason}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Changements d'étape">
        {d.opportunityEvents.length === 0 ? (
          <Empty>Aucun changement.</Empty>
        ) : (
          <ul className="space-y-1 text-sm">
            {d.opportunityEvents.map((e) => (
              <li key={e.id}>
                <DateTime iso={e.created_at} /> · {e.from_stage ? (LABELS.stage as Record<string, string>)[e.from_stage] : "—"} → {(LABELS.stage as Record<string, string>)[e.to_stage]} {e.note && `· ${e.note}`}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
