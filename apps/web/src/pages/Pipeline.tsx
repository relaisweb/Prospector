import { LABELS, PAYMENT_MODES, TRANSITIONS, parseDollarsToCents, type Stage } from "@rwp/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";
import { Link } from "react-router";
import { ApiFailure, get, newKey, qs, send, type Envelope } from "../api";
import { Badge, Button, DateTime, DemoBadge, Dialog, Empty, ErrorBox, Loading, Money, Notice, PageTitle, PriorityBadge, Select, StageBadge, Table, Td, TextInput, cx, localInputToIso, isoToLocalInput } from "../components/ui";
import { useScope, useStoredState } from "../scope";

type Opp = Record<string, any>;
const stageLabel = (s: string) => (LABELS.stage as Record<string, string>)[s] ?? s;
const PAYMENT_LABEL: Record<string, string> = { VIREMENT: "Virement", CARTE: "Carte", CHEQUE: "Chèque", PRELEVEMENT: "Prélèvement", AUTRE: "Autre" };

function useOffers() {
  return useQuery({ queryKey: ["offers"], queryFn: () => get<Opp[]>("/offers") });
}

/** Changement d'étape contrôlé : champs requis pour WON/LOST, réouverture explicite. */
export function TransitionDialog({ opp, to, onClose, onSubmit, busy, error }: { opp: Opp; to: Stage | "REOPEN" | null; onClose: () => void; onSubmit: (body: Record<string, unknown>) => void; busy: boolean; error: unknown }) {
  const offers = useOffers();
  const active = (offers.data?.data ?? []).filter((o) => o.active);
  const [note, setNote] = useState("");
  const [lossReason, setLossReason] = useState("");
  const [offerId, setOfferId] = useState("");
  const [oneTime, setOneTime] = useState("");
  const [monthly, setMonthly] = useState("");
  const [payment, setPayment] = useState("VIREMENT");
  const [signedAt, setSignedAt] = useState(() => isoToLocalInput(new Date().toISOString()));
  const [subStart, setSubStart] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  if (!to) return null;
  const offer = active.find((o) => o.id === offerId);
  const submit = () => {
    setLocalError(null);
    if (to === "REOPEN") return onSubmit({ stage: "TO_REVIEW", reopen: true, note: note || null });
    const body: Record<string, unknown> = { stage: to, note: note || null };
    if (to === "LOST") body.lossReason = lossReason;
    if (to === "WON") {
      const ot = oneTime ? parseDollarsToCents(oneTime) : offer?.one_time_cents;
      const mo = monthly ? parseDollarsToCents(monthly) : offer?.monthly_cents;
      if (ot === null || mo === null) return setLocalError("Montant invalide (ex. 1500 ou 1 500,00).");
      Object.assign(body, { offerId, oneTimeCents: ot, monthlyCents: mo, paymentMode: payment, signedAt: localInputToIso(signedAt), subscriptionStart: subStart ? new Date(subStart).toISOString() : null });
    }
    onSubmit(body);
  };
  return (
    <Dialog open title={to === "REOPEN" ? "Rouvrir le dossier" : `Passer à « ${stageLabel(to)} »`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="mb-2 text-sm">
          {opp.trade_name || opp.legal_name} : {stageLabel(opp.stage)} → {to === "REOPEN" ? stageLabel("TO_REVIEW") : stageLabel(to)}
        </p>
        {to === "LOST" && <TextInput label="Motif de perte (obligatoire)" value={lossReason} onChange={(e) => setLossReason(e.target.value)} required minLength={3} maxLength={500} />}
        {to === "WON" && (
          <>
            <Select label="Offre" value={offerId} onChange={(e) => setOfferId(e.target.value)} required options={[{ value: "", label: "— choisir —" }, ...active.map((o) => ({ value: o.id, label: `${o.name} (${(o.one_time_cents / 100).toFixed(0)} $ + ${(o.monthly_cents / 100).toFixed(0)} $/mois)` }))]} />
            <div className="grid gap-x-3 sm:grid-cols-2">
              <TextInput label="Montant ponctuel signé ($, HT)" value={oneTime} onChange={(e) => setOneTime(e.target.value)} placeholder={offer ? String(offer.one_time_cents / 100) : ""} hint="Vide = prix de l'offre" />
              <TextInput label="Mensuel signé ($, HT)" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder={offer ? String(offer.monthly_cents / 100) : ""} />
              <Select label="Mode de paiement" value={payment} onChange={(e) => setPayment(e.target.value)} options={PAYMENT_MODES.map((p) => ({ value: p, label: PAYMENT_LABEL[p] ?? p }))} />
              <TextInput label="Date de signature" type="datetime-local" value={signedAt} onChange={(e) => setSignedAt(e.target.value)} required />
              <TextInput label="Début de l'abonnement" type="date" value={subStart} onChange={(e) => setSubStart(e.target.value)} hint="Requis pour compter le MRR" />
            </div>
          </>
        )}
        <TextInput label="Note (facultative)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        {localError && (
          <p role="alert" className="text-sm text-red-800">
            {localError}
          </p>
        )}
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" busy={busy}>
          Confirmer
        </Button>
      </form>
    </Dialog>
  );
}

/** Mutation d'étape avec mise à jour optimiste et retour arrière en cas d'échec (409 inclus). */
function useStageMutation(listKey: unknown[] | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ opp, body }: { opp: Opp; body: Record<string, unknown> }) => send<Opp>("PATCH", `/opportunities/${opp.id}`, { version: opp.version, ...body }),
    onMutate: async ({ opp, body }) => {
      if (!listKey) return {};
      await qc.cancelQueries({ queryKey: listKey });
      const prev = qc.getQueryData<Envelope<Opp[]>>(listKey);
      if (prev && body.stage) qc.setQueryData(listKey, { ...prev, data: prev.data.map((o) => (o.id === opp.id ? { ...o, stage: body.stage } : o)) });
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (listKey && ctx?.prev) qc.setQueryData(listKey, ctx.prev);
    },
    onSettled: () => qc.invalidateQueries(),
  });
}

export function OpportunityPanel({ opp, compact }: { opp: Opp; compact?: boolean }) {
  const m = useStageMutation(null);
  const [to, setTo] = useState<Stage | "REOPEN" | null>(null);
  const next = TRANSITIONS[opp.stage as Stage] ?? [];
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <StageBadge stage={opp.stage} />
        <span className="text-xs text-slate-600">
          v{opp.version} · mise à jour <DateTime iso={opp.updated_at} />
        </span>
      </div>
      {opp.stage === "WON" && (
        <p className="mt-1">
          Signé <DateTime iso={opp.signed_at} /> · <Money cents={opp.one_time_cents} /> + <Money cents={opp.monthly_cents} />
          /mois · {PAYMENT_LABEL[opp.payment_mode] ?? opp.payment_mode}
        </p>
      )}
      {!compact && (
        <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Changer d'étape">
          {next.map((s) => (
            <Button key={s} onClick={() => setTo(s)} variant={s === "LOST" ? "ghost" : "secondary"}>
              → {stageLabel(s)}
            </Button>
          ))}
        </div>
      )}
      {opp.stage === "LOST" && (
        <Button className="mt-2" onClick={() => setTo("REOPEN")}>
          Rouvrir (explicite)
        </Button>
      )}
      {m.error instanceof ApiFailure && m.error.status === 409 && <Notice tone="warn">Conflit : la fiche a changé ailleurs. Elle a été rechargée ; réessayez.</Notice>}
      {!compact && <Proposals opp={opp} />}
      <TransitionDialog
        opp={opp}
        to={to}
        onClose={() => setTo(null)}
        busy={m.isPending}
        error={m.error}
        onSubmit={(body) => m.mutate({ opp, body }, { onSuccess: () => setTo(null) })}
      />
    </div>
  );
}

function Proposals({ opp }: { opp: Opp }) {
  const qc = useQueryClient();
  const offers = useOffers();
  const list = useQuery({ queryKey: ["proposals", opp.id], queryFn: () => get<Opp[]>(`/proposals${qs({ opportunityId: opp.id })}`) });
  const [offerId, setOfferId] = useState("");
  const [discount, setDiscount] = useState("");
  const create = useMutation({
    mutationFn: () => send("POST", "/proposals", { opportunityId: opp.id, offerId, discountCents: discount ? (parseDollarsToCents(discount) ?? 0) : 0, status: "DRAFT", idempotencyKey: newKey("prop") }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const patch = useMutation({ mutationFn: ({ p, status }: { p: Opp; status: string }) => send("PATCH", `/proposals/${p.id}`, { version: p.version, status, sentAt: status === "SENT" ? new Date().toISOString() : undefined }), onSuccess: () => qc.invalidateQueries() });
  const rows = list.data?.data ?? [];
  return (
    <div className="mt-3 border-t border-slate-100 pt-2">
      <h3 className="mb-1 font-medium">Propositions</h3>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-600">Aucune proposition.</p>
      ) : (
        <ul className="space-y-1">
          {rows.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <Badge>{p.status}</Badge> {JSON.parse(p.offer_snapshot_json || "{}").name ?? "Offre"} · <Money cents={p.one_time_cents - p.discount_cents} /> + <Money cents={p.monthly_cents} />
              /mois · <DateTime iso={p.created_at} />
              {p.status === "DRAFT" && <Button onClick={() => patch.mutate({ p, status: "SENT" })}>Marquer envoyée</Button>}
              {p.status === "SENT" && (
                <>
                  <Button onClick={() => patch.mutate({ p, status: "ACCEPTED" })}>Acceptée</Button>
                  <Button variant="ghost" onClick={() => patch.mutate({ p, status: "REFUSED" })}>
                    Refusée
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {opp.stage !== "WON" && opp.stage !== "LOST" && (
        <form
          className="mt-2 grid items-end gap-x-2 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Select label="Offre" value={offerId} onChange={(e) => setOfferId(e.target.value)} required options={[{ value: "", label: "— choisir —" }, ...(offers.data?.data ?? []).filter((o) => o.active).map((o) => ({ value: o.id, label: o.name }))]} />
          <TextInput label="Rabais ($)" value={discount} onChange={(e) => setDiscount(e.target.value)} />
          <div className="mb-3">
            <Button type="submit" busy={create.isPending} disabled={!offerId}>
              Créer la proposition
            </Button>
          </div>
        </form>
      )}
      <ErrorBox error={create.error ?? patch.error} />
    </div>
  );
}

const BOARD: Stage[] = ["NEW", "TO_REVIEW", "READY", "CONTACTED", "INTERESTED", "DEMO_PLANNED", "DEMO_PRESENTED", "QUOTE_SENT", "ON_HOLD", "WON", "LOST"];

export function Pipeline() {
  const { scope } = useScope();
  const [view, setView] = useStoredState("pipeline.view", { mode: "kanban", open: "yes" });
  const key = ["opportunities", scope, view.open];
  const q = useQuery({ queryKey: key, queryFn: () => get<Opp[]>(`/opportunities${qs({ scope, open: view.open || undefined, limit: 100 })}`) });
  const m = useStageMutation(key);
  const [pending, setPending] = useState<{ opp: Opp; to: Stage | "REOPEN" } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const rows = q.data?.data ?? [];
  const request = (opp: Opp, to: Stage) => {
    if (to === opp.stage) return;
    if (!(TRANSITIONS[opp.stage as Stage] ?? []).includes(to)) {
      setAnnounce(`Transition ${stageLabel(opp.stage)} → ${stageLabel(to)} non permise.`);
      return;
    }
    // WON/LOST exigent des champs : boîte de dialogue ; sinon mise à jour optimiste directe.
    if (to === "WON" || to === "LOST") setPending({ opp, to });
    else
      m.mutate(
        { opp, body: { stage: to } },
        {
          onSuccess: () => setAnnounce(`${opp.trade_name || opp.legal_name} déplacée vers ${stageLabel(to)}.`),
          onError: () => setAnnounce("Échec du déplacement : retour à l'étape précédente."),
        },
      );
  };
  const onDrop = (e: DragEvent, to: Stage) => {
    e.preventDefault();
    const opp = rows.find((o) => o.id === (e.dataTransfer.getData("text/plain") || dragId));
    setDragId(null);
    if (opp) request(opp, to);
  };
  return (
    <>
      <PageTitle subtitle="Glisser-déposer ou menu « Déplacer » (accessible au clavier). Les transitions sont contrôlées côté serveur.">Pipeline</PageTitle>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="w-40">
          <Select label="Vue" value={view.mode} onChange={(e) => setView({ ...view, mode: e.target.value })} options={[{ value: "kanban", label: "Kanban" }, { value: "list", label: "Liste" }]} />
        </div>
        <div className="w-48">
          <Select label="Opportunités" value={view.open} onChange={(e) => setView({ ...view, open: e.target.value })} options={[{ value: "yes", label: "Actives" }, { value: "no", label: "Fermées" }, { value: "", label: "Toutes" }]} />
        </div>
      </div>
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
      {announce && <p className="mb-2 text-sm text-slate-700">{announce}</p>}
      <ErrorBox error={m.error} />
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {!q.isLoading && rows.length === 0 && !q.error && <Empty>Aucune opportunité. Créez-en une depuis la fiche d'un prospect (onglet CRM).</Empty>}
      {rows.length > 0 && view.mode === "kanban" && (
        <div className="relative flex gap-3 overflow-x-auto pb-3">
          {BOARD.filter((s) => (view.open === "yes" ? s !== "WON" && s !== "LOST" : view.open === "no" ? s === "WON" || s === "LOST" : true)).map((s) => {
            const col = rows.filter((o) => o.stage === s);
            const allowed = dragId ? (TRANSITIONS[rows.find((o) => o.id === dragId)?.stage as Stage] ?? []).includes(s) : false;
            return (
              <section
                key={s}
                aria-label={`${stageLabel(s)} (${col.length})`}
                onDragOver={(e) => allowed && e.preventDefault()}
                onDrop={(e) => onDrop(e, s)}
                className={cx("w-64 shrink-0 rounded-lg border bg-slate-100 p-2", allowed ? "border-accent-600 ring-2 ring-accent-600/30" : "border-slate-200")}
              >
                <h2 className="mb-2 text-sm font-semibold text-nuit-900">
                  {stageLabel(s)} <span className="text-slate-600">({col.length})</span>
                </h2>
                <ul className="space-y-2">
                  {col.map((o) => (
                    <li key={o.id} draggable onDragStart={(e) => (e.dataTransfer.setData("text/plain", o.id), setDragId(o.id))} onDragEnd={() => setDragId(null)} className="cursor-grab rounded-md border border-slate-200 bg-white p-2 text-sm shadow-sm">
                      <Link to={`/prospects/${o.company_id}`} className="font-medium text-accent-700 underline">
                        {o.trade_name || o.legal_name}
                      </Link>{" "}
                      <DemoBadge isDemo={o.is_demo} />
                      <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-600">
                        <PriorityBadge priority={o.priority} score={o.score_current} provisional={o.score_provisional} />
                        {o.next_due_at && (
                          <span>
                            suivi <DateTime iso={o.next_due_at} />
                          </span>
                        )}
                      </div>
                      <MoveMenu opp={o} onMove={(to) => request(o, to)} />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {rows.length > 0 && view.mode === "list" && (
        <Table caption="Opportunités" head={["Entreprise", "Étape", "Priorité", "Prochain suivi", "Mise à jour", "Déplacer"]}>
          {rows.map((o) => (
            <tr key={o.id}>
              <Td>
                <Link to={`/prospects/${o.company_id}`} className="text-accent-700 underline">
                  {o.trade_name || o.legal_name}
                </Link>{" "}
                <DemoBadge isDemo={o.is_demo} />
              </Td>
              <Td>
                <StageBadge stage={o.stage} />
              </Td>
              <Td>
                <PriorityBadge priority={o.priority} score={o.score_current} provisional={o.score_provisional} />
              </Td>
              <Td>
                <DateTime iso={o.next_due_at} />
              </Td>
              <Td>
                <DateTime iso={o.updated_at} />
              </Td>
              <Td>
                <MoveMenu opp={o} onMove={(to) => request(o, to)} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {pending && (
        <TransitionDialog
          opp={pending.opp}
          to={pending.to}
          onClose={() => setPending(null)}
          busy={m.isPending}
          error={m.error}
          onSubmit={(body) => m.mutate({ opp: pending.opp, body }, { onSuccess: () => setPending(null) })}
        />
      )}
    </>
  );
}

function MoveMenu({ opp, onMove }: { opp: Opp; onMove: (to: Stage) => void }) {
  const next = TRANSITIONS[opp.stage as Stage] ?? [];
  if (next.length === 0) return null;
  return (
    <label className="mt-1 block text-xs">
      <span className="sr-only">Déplacer {opp.trade_name || opp.legal_name} vers</span>
      <select
        className="mt-1 w-full rounded border border-slate-400 bg-white px-1 py-1 text-xs"
        value=""
        onChange={(e) => e.target.value && onMove(e.target.value as Stage)}
        aria-label={`Déplacer ${opp.trade_name || opp.legal_name}`}
      >
        <option value="">Déplacer vers…</option>
        {next.map((s) => (
          <option key={s} value={s}>
            {stageLabel(s)}
          </option>
        ))}
      </select>
    </label>
  );
}
