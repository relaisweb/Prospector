import { CONFIDENCES, LABELS, STAGES, TRADES, WEB_STATUSES, formatDate } from "@rwp/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ApiFailure, qs, send } from "../api";
import { useMe } from "../components/Layout";
import { MoreButton, usePaged } from "../components/paged";
import { Badge, Button, Checkbox, DemoBadge, Dialog, Empty, ErrorBox, Loading, Notice, PageTitle, PriorityBadge, Select, StageBadge, Table, Td, TextArea, TextInput, WebStatusBadge } from "../components/ui";
import { useScope, useStoredState } from "../scope";

const MAX_SELECTION = 100;
type Row = Record<string, any>;
const opt = (o: Record<string, string>) => [{ value: "", label: "Tous" }, ...Object.entries(o).map(([value, label]) => ({ value, label }))];

const EMPTY = { q: "", municipality: "", region: "", trade: "", origin: "", webStatus: "", priority: "", confidence: "", stage: "", excluded: "", review: "", sort: "score" };

export function Prospects() {
  const { scope } = useScope();
  const me = useMe();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [f, setF] = useStoredState("prospects.filters", EMPTY);
  const [draft, setDraft] = useState(f);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(sp.get("new") === "1");
  const params = { ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), scope, limit: 50 };
  const q = usePaged<Row>(["companies"], "/companies", params);
  const toggle = (id: string) => {
    const n = new Set(selected);
    if (n.has(id)) n.delete(id);
    else if (n.size < MAX_SELECTION) n.add(id);
    setSelected(n);
  };
  const apply = (e: FormEvent) => {
    e.preventDefault();
    setF(draft);
    setSelected(new Set());
  };
  const isAdmin = me.data?.data.role === "ADMIN";
  return (
    <>
      <PageTitle
        subtitle="Actions en lot limitées aux recherches, audits et export admissible. Jamais de contact en lot."
        actions={
          <>
            <Button variant="primary" onClick={() => setCreating(true)}>
              Ajouter une entreprise
            </Button>
            {isAdmin && (
              <a className="inline-flex min-h-10 items-center rounded-md border border-slate-300 bg-white px-3 text-sm" href={`/api/v1/exports/companies${qs({ scope, webStatus: f.webStatus || undefined, priority: f.priority || undefined })}`} download>
                Exporter (CSV autorisé)
              </a>
            )}
          </>
        }
      >
        Prospects
      </PageTitle>
      <form onSubmit={apply} className="mb-4 rounded-lg border border-slate-200 bg-white p-3" aria-label="Filtres">
        <div className="grid gap-x-3 sm:grid-cols-2 lg:grid-cols-4">
          <TextInput label="Recherche (nom, NEQ, licence RBQ)" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} maxLength={100} />
          <TextInput label="Municipalité" value={draft.municipality} onChange={(e) => setDraft({ ...draft, municipality: e.target.value })} />
          <TextInput label="Région" value={draft.region} onChange={(e) => setDraft({ ...draft, region: e.target.value })} />
          <Select label="Métier" value={draft.trade} onChange={(e) => setDraft({ ...draft, trade: e.target.value })} options={opt(TRADES)} />
          <Select label="Source" value={draft.origin} onChange={(e) => setDraft({ ...draft, origin: e.target.value })} options={opt({ IMPORT: "Import", MANUAL: "Manuelle", DEMO: "Démo" })} />
          <Select label="Statut web" value={draft.webStatus} onChange={(e) => setDraft({ ...draft, webStatus: e.target.value })} options={opt(Object.fromEntries(WEB_STATUSES.map((w) => [w, LABELS.webStatus[w]])))} />
          <Select label="Priorité" value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value })} options={opt({ A: "A", B: "B", C: "C", D: "D" })} />
          <Select label="Confiance" value={draft.confidence} onChange={(e) => setDraft({ ...draft, confidence: e.target.value })} options={opt(Object.fromEntries(CONFIDENCES.map((c) => [c, { LOW: "Faible", MEDIUM: "Moyenne", HIGH: "Élevée" }[c]])))} />
          <Select label="État CRM" value={draft.stage} onChange={(e) => setDraft({ ...draft, stage: e.target.value })} options={opt(Object.fromEntries(STAGES.map((s) => [s, LABELS.stage[s]])))} />
          <Select label="Exclusion" value={draft.excluded} onChange={(e) => setDraft({ ...draft, excluded: e.target.value })} options={opt({ no: "Non exclues", yes: "Exclues" })} />
          <Select label="À revoir" value={draft.review} onChange={(e) => setDraft({ ...draft, review: e.target.value })} options={opt({ yes: "Revue requise", no: "Sans revue" })} />
          <Select label="Tri" value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value })} options={[{ value: "score", label: "Score" }, { value: "created", label: "Date d'ajout" }, { value: "name", label: "Nom" }]} />
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="primary">
            Filtrer
          </Button>
          <Button
            onClick={() => {
              setDraft(EMPTY);
              setF(EMPTY);
            }}
          >
            Réinitialiser
          </Button>
        </div>
      </form>
      {selected.size > 0 && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-md border border-accent-600 bg-blue-50 p-2 text-sm" role="region" aria-label="Sélection">
          <span>
            {selected.size} sélectionnée(s) (max {MAX_SELECTION})
          </span>
          <Button onClick={() => nav(`/jobs?kind=SEARCH&ids=${[...selected].join(",")}`)}>Préparer une recherche</Button>
          <Button onClick={() => nav(`/jobs?kind=AUDIT&ids=${[...selected].join(",")}`)}>Préparer un audit</Button>
          <Button variant="ghost" onClick={() => setSelected(new Set())}>
            Vider
          </Button>
        </div>
      )}
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {!q.isLoading && !q.error && q.rows.length === 0 && <Empty>Aucune entreprise ne correspond. {scope === "demo" ? "Lancez « npm run seed » pour les données démo." : "Importez un fichier ou ajoutez une entreprise."}</Empty>}
      {q.rows.length > 0 && (
        <Table caption="Liste des prospects" head={["Sélection", "Nom", "Ville", "Métier", "Licence", "Présence web", "Vérifiée", "Priorité", "CRM", "Prochain suivi"]}>
          {q.rows.map((r) => (
            <tr key={r.id} className={r.excluded ? "bg-red-50/40" : undefined}>
              <Td>
                <input type="checkbox" className="h-5 w-5" aria-label={`Sélectionner ${r.trade_name || r.legal_name}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} disabled={!selected.has(r.id) && selected.size >= MAX_SELECTION} />
              </Td>
              <Td>
                <Link to={`/prospects/${r.id}`} className="inline-block min-w-40 font-medium text-accent-700 underline">
                  {r.trade_name || r.legal_name}
                </Link>{" "}
                <DemoBadge isDemo={r.is_demo} />
                {r.excluded ? <Badge tone="red">exclue</Badge> : null}
                {r.review_required ? <Badge tone="amber">à revoir</Badge> : null}
                {r.trade_name && <div className="text-xs text-slate-600">{r.legal_name}</div>}
              </Td>
              <Td>{r.municipality ?? "—"}</Td>
              <Td>{r.primary_trade ? (TRADES[r.primary_trade] ?? r.primary_trade) : "—"}</Td>
              <Td className="font-mono text-xs">{r.rbq_number ?? "—"}</Td>
              <Td>
                <WebStatusBadge status={r.web_status} validated={r.web_status_validated} />
              </Td>
              <Td>{r.verified_at ? <time dateTime={r.verified_at}>{formatDate(r.verified_at)}</time> : <span className="text-slate-500">non</span>}</Td>
              <Td>
                <PriorityBadge priority={r.priority} score={r.score_current} provisional={r.score_provisional} />
              </Td>
              <Td>
                <StageBadge stage={r.stage} />
              </Td>
              <Td>
                {r.next_due_at ? <time dateTime={r.next_due_at}>{formatDate(r.next_due_at)}</time> : "—"}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <MoreButton q={q} />
      <Dialog open={creating} title="Ajouter une entreprise" onClose={() => setCreating(false)}>
        <CompanyForm onCreated={(id) => nav(`/prospects/${id}`)} />
      </Dialog>
    </>
  );
}

function CompanyForm({ onCreated }: { onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ legalName: "", tradeName: "", municipality: "", region: "", postalCode: "", primaryTrade: "", neq: "", rbqNumber: "", website: "", notes: "" });
  const [confirmDup, setConfirmDup] = useState(false);
  const m = useMutation({
    mutationFn: () => send<{ id: string }>("POST", "/companies", { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim() || null])), legalName: v.legalName, confirmPossibleDuplicate: confirmDup || undefined }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["companies"] });
      onCreated(r.data.id);
    },
  });
  const dup = m.error instanceof ApiFailure && m.error.code === "POSSIBLE_DUPLICATE";
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <Notice>Saisissez uniquement des informations d'entreprise publiques et vérifiables. Aucune donnée privée.</Notice>
      <TextInput label="Nom légal" value={v.legalName} onChange={set("legalName")} required maxLength={300} />
      <TextInput label="Nom commercial" value={v.tradeName} onChange={set("tradeName")} maxLength={300} />
      <div className="grid gap-x-3 sm:grid-cols-2">
        <TextInput label="Municipalité" value={v.municipality} onChange={set("municipality")} />
        <TextInput label="Région" value={v.region} onChange={set("region")} />
        <TextInput label="Code postal" value={v.postalCode} onChange={set("postalCode")} maxLength={10} />
        <Select label="Métier" value={v.primaryTrade} onChange={set("primaryTrade")} options={[{ value: "", label: "Inconnu" }, ...Object.entries(TRADES).map(([value, label]) => ({ value, label }))]} />
        <TextInput label="NEQ" value={v.neq} onChange={set("neq")} inputMode="numeric" hint="10 chiffres" />
        <TextInput label="Licence RBQ" value={v.rbqNumber} onChange={set("rbqNumber")} inputMode="numeric" hint="Zéros initiaux conservés" />
      </div>
      <TextInput label="Site web (proposé, à valider)" value={v.website} onChange={set("website")} type="url" placeholder="https://" />
      <TextArea label="Notes" value={v.notes} onChange={set("notes")} maxLength={5000} />
      {dup && <Checkbox label="Je confirme qu'il s'agit d'une entreprise distincte (la fiche sera mise en revue)" checked={confirmDup} onChange={(e) => setConfirmDup(e.target.checked)} />}
      <ErrorBox error={m.error} />
      <Button type="submit" variant="primary" busy={m.isPending}>
        Créer
      </Button>
    </form>
  );
}
