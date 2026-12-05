import { formatCents, parseDollarsToCents } from "@rwp/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { get, send } from "../api";
import { useMe } from "../components/Layout";
import { Badge, Button, Checkbox, DateTime, DemoBadge, Dialog, Empty, ErrorBox, Loading, Money, Notice, PageTitle, Table, Td, TextArea, TextInput } from "../components/ui";

type O = Record<string, any>;

function OfferForm({ offer, onDone }: { offer?: O; onDone: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({
    code: offer?.code ?? "",
    name: offer?.name ?? "",
    description: offer?.description ?? "",
    oneTime: offer ? String(offer.one_time_cents / 100) : "",
    setup: offer?.setup_fee_cents != null ? String(offer.setup_fee_cents / 100) : "",
    monthly: offer ? String(offer.monthly_cents / 100) : "",
    active: offer ? !!offer.active : true,
  });
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (b: Record<string, unknown>) => (offer ? send("PATCH", `/offers/${offer.id}`, { ...b, version: offer.version }) : send("POST", "/offers", b)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["offers"] });
      onDone();
    },
  });
  const submit = () => {
    const oneTimeCents = parseDollarsToCents(v.oneTime);
    const monthlyCents = parseDollarsToCents(v.monthly);
    const setupFeeCents = v.setup ? parseDollarsToCents(v.setup) : null;
    if (oneTimeCents === null || monthlyCents === null || (v.setup && setupFeeCents === null)) return setErr("Montant invalide (ex. 1500 ou 1 500,00).");
    setErr(null);
    m.mutate({ code: v.code, name: v.name, description: v.description || null, oneTimeCents, monthlyCents, setupFeeCents, active: v.active });
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <TextInput label="Code" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} required pattern="[A-Z0-9_]{2,30}" hint="Majuscules, chiffres, _" />
      <TextInput label="Nom" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required />
      <TextArea label="Description" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
      <div className="grid gap-x-3 sm:grid-cols-3">
        <TextInput label="Prix ponctuel ($ HT)" value={v.oneTime} onChange={(e) => setV({ ...v, oneTime: e.target.value })} required inputMode="decimal" />
        <TextInput label="Frais de mise en place ($)" value={v.setup} onChange={(e) => setV({ ...v, setup: e.target.value })} inputMode="decimal" />
        <TextInput label="Mensuel ($ HT)" value={v.monthly} onChange={(e) => setV({ ...v, monthly: e.target.value })} required inputMode="decimal" />
      </div>
      <Checkbox label="Offre active" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
      {err && (
        <p role="alert" className="text-sm text-red-800">
          {err}
        </p>
      )}
      <ErrorBox error={m.error} />
      <Button type="submit" variant="primary" busy={m.isPending}>
        Enregistrer
      </Button>
    </form>
  );
}

export function Offers() {
  const me = useMe();
  const isAdmin = me.data?.data.role === "ADMIN";
  const offers = useQuery({ queryKey: ["offers"], queryFn: () => get<O[]>("/offers") });
  const proposals = useQuery({ queryKey: ["proposals", "all"], queryFn: () => get<O[]>("/proposals") });
  const [edit, setEdit] = useState<O | "new" | null>(null);
  return (
    <>
      <PageTitle subtitle="Prix de départ configurables, en dollars canadiens, hors taxes. Une proposition fige un instantané de l'offre." actions={isAdmin && <Button variant="primary" onClick={() => setEdit("new")}>Nouvelle offre</Button>}>
        Offres
      </PageTitle>
      <Notice>Les modifications de prix ne changent pas les propositions ni les contrats déjà enregistrés (instantanés immuables).</Notice>
      {offers.isLoading && <Loading />}
      <ErrorBox error={offers.error} onRetry={() => offers.refetch()} />
      {offers.data && (
        <div className="grid gap-3 md:grid-cols-3">
          {offers.data.data.map((o) => (
            <article key={o.id} className="rounded-lg border border-slate-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-nuit-900">
                {o.name} {!o.active && <Badge>inactive</Badge>}
              </h2>
              <p className="text-xs text-slate-600">
                {o.code} · v{o.version}
              </p>
              <p className="mt-2 text-xl font-semibold">{formatCents(o.one_time_cents)}</p>
              <p className="text-sm">+ {formatCents(o.monthly_cents)} / mois {o.setup_fee_cents ? `· mise en place ${formatCents(o.setup_fee_cents)}` : ""}</p>
              {o.description && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{o.description}</p>}
              {isAdmin && (
                <Button className="mt-3" onClick={() => setEdit(o)}>
                  Modifier
                </Button>
              )}
            </article>
          ))}
        </div>
      )}
      <h2 className="mb-2 mt-6 text-lg font-semibold text-nuit-900">Historique des propositions</h2>
      {proposals.isLoading && <Loading />}
      <ErrorBox error={proposals.error} />
      {proposals.data && proposals.data.data.length === 0 && <Empty>Aucune proposition.</Empty>}
      {proposals.data && proposals.data.data.length > 0 && (
        <Table caption="Propositions" head={["Créée", "Entreprise", "Offre", "Montants", "État", "Envoyée"]}>
          {proposals.data.data.map((p) => (
            <tr key={p.id}>
              <Td>
                <DateTime iso={p.created_at} />
              </Td>
              <Td>
                <Link className="text-accent-700 underline" to={`/prospects/${p.company_id}`}>
                  {p.trade_name || p.legal_name}
                </Link>{" "}
                <DemoBadge isDemo={p.is_demo} />
              </Td>
              <Td>{JSON.parse(p.offer_snapshot_json || "{}").name ?? "—"}</Td>
              <Td>
                <Money cents={p.one_time_cents - p.discount_cents} /> + <Money cents={p.monthly_cents} />
                /mois
              </Td>
              <Td>
                <Badge tone={p.status === "ACCEPTED" ? "green" : p.status === "REFUSED" ? "red" : "slate"}>{p.status}</Badge>
              </Td>
              <Td>
                <DateTime iso={p.sent_at} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <Dialog open={!!edit} title={edit === "new" ? "Nouvelle offre" : "Modifier l'offre"} onClose={() => setEdit(null)}>
        {edit && <OfferForm offer={edit === "new" ? undefined : edit} onDone={() => setEdit(null)} />}
      </Dialog>
    </>
  );
}
