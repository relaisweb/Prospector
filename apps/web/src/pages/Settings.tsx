import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { get, send } from "../api";
import { useMe } from "../components/Layout";
import { Badge, Button, Card, Checkbox, DateTime, ErrorBox, Loading, Notice, PageTitle, Select, TextInput } from "../components/ui";

type S = Record<string, any>;

const SECTION: Record<string, { title: string; hint?: string }> = {
  targets: { title: "Zones et métiers ciblés", hint: "Listes séparées par des virgules." },
  daily: { title: "File du jour" },
  budget: { title: "Quotas et budget API", hint: "Montants en dollars canadiens. Les plafonds sont appliqués atomiquement côté serveur." },
  providers: { title: "Fournisseurs", hint: "Un fournisseur payant exige clé (secret Wrangler), approbation documentée, droits de stockage validés et prix configuré." },
  compliance: { title: "Règles de conformité", hint: "LCAP/CASL, LNNTE, Loi 25 : validation juridique recommandée." },
  sender: { title: "Identité de l'expéditeur", hint: "Requise pour tout brouillon de courriel (LCAP)." },
  retention: { title: "Rétention (jours / mois)" },
  categoryTradeMapping: { title: "Correspondance sous-catégories RBQ → métier", hint: "Aucune correspondance supposée : à établir à partir de la nomenclature officielle." },
  scoringWeights: { title: "Barème de score (versionné)", hint: "Toute modification exige d'incrémenter la version, puis un recalcul explicite." },
};

const LABEL: Record<string, string> = {
  trades: "Métiers",
  regions: "Régions",
  municipalities: "Municipalités",
  size: "Taille",
  minScore: "Score minimal",
  monthlyCad: "Plafond mensuel ($)",
  jobCad: "Plafond par traitement ($)",
  searchesPerDay: "Recherches par jour",
  searchesPerCompany: "Recherches max par entreprise",
  concurrencyPerProvider: "Appels simultanés par fournisseur",
  brave: "Brave Search API",
  approved: "Approuvé (conditions lues)",
  approvalNote: "Note d'approbation",
  costPerRequestMicros: "Coût par requête (micro-dollars CAD)",
  storageRightsValidated: "Droits de stockage validés",
  mockSearch: "Simulation de recherche (démo)",
  httpAudit: "Audit HTTP/HTML",
  enabled: "Activé",
  ai: "IA (facultative)",
  provider: "Fournisseur",
  model: "Modèle",
  callWindowStart: "Début de la plage d'appel",
  callWindowEnd: "Fin de la plage d'appel",
  maxFollowUps: "Relances max",
  dnclReviewed: "Obligations LNNTE revues",
  privacyOfficer: "Responsable de la protection des renseignements",
  businessName: "Nom de l'entreprise",
  postalAddress: "Adresse postale",
  contactEmail: "Courriel de contact",
  contactPhone: "Téléphone",
  unsubscribeText: "Texte de désabonnement",
  auditDays: "Audits (jours)",
  inactiveProspectMonths: "Prospects inactifs (mois)",
  rawFileDays: "Fichiers bruts (jours)",
  logsDays: "Journaux (jours)",
  version: "Version",
};

/** Formulaire générique dérivé de la valeur : booléen, nombre, texte, liste, objet imbriqué. */
function FieldsFor({ value, onChange, path = "" }: { value: S; onChange: (v: S) => void; path?: string }) {
  return (
    <>
      {Object.entries(value).map(([k, v]) => {
        const label = LABEL[k] ?? k;
        const set = (nv: unknown) => onChange({ ...value, [k]: nv });
        if (k === "max") return null;
        if (typeof v === "boolean") return <Checkbox key={k} label={label} checked={v} onChange={(e) => set(e.target.checked)} />;
        if (typeof v === "number") return <TextInput key={k} label={label} type="number" step="any" value={String(v)} onChange={(e) => set(e.target.value === "" ? 0 : Number(e.target.value))} />;
        if (k === "provider" && path.endsWith("ai")) return <Select key={k} label={label} value={String(v)} onChange={(e) => set(e.target.value)} options={["disabled", "anthropic", "openai", "workers-ai"].map((x) => ({ value: x, label: x }))} />;
        if (Array.isArray(v)) return <TextInput key={k} label={label} value={v.join(", ")} onChange={(e) => set(e.target.value.split(",").map((x) => x.trim()).filter(Boolean))} />;
        if (v && typeof v === "object")
          return (
            <fieldset key={k} className="mb-3 rounded border border-slate-200 p-2">
              <legend className="px-1 text-sm font-medium">{label}</legend>
              <FieldsFor value={v} onChange={set} path={`${path}.${k}`} />
            </fieldset>
          );
        if (k === "costPerRequestMicros") return <TextInput key={k} label={label} type="number" value={v == null ? "" : String(v)} onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))} />;
        return <TextInput key={k} label={label} value={v == null ? "" : String(v)} onChange={(e) => set(e.target.value === "" ? null : e.target.value)} />;
      })}
    </>
  );
}

function SettingCard({ k, value, version, admin }: { k: string; value: S; version?: number; admin: boolean }) {
  const qc = useQueryClient();
  const [v, setV] = useState(value);
  const [raw, setRaw] = useState(() => JSON.stringify(value, null, 2));
  const isMap = k === "categoryTradeMapping";
  const m = useMutation({
    mutationFn: () => send("PATCH", "/settings", { key: k, value: isMap ? JSON.parse(raw) : v, version }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
  const meta = SECTION[k] ?? { title: k };
  return (
    <Card title={meta.title}>
      {meta.hint && <p className="mb-2 text-xs text-slate-600">{meta.hint}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <fieldset disabled={!admin}>
          {isMap ? (
            <label className="block text-sm">
              Correspondance JSON (code → métier)
              <textarea className="mt-1 block w-full rounded border border-slate-400 p-2 font-mono text-xs" rows={6} value={raw} onChange={(e) => setRaw(e.target.value)} />
            </label>
          ) : (
            <FieldsFor value={v} onChange={setV} path={k} />
          )}
        </fieldset>
        <ErrorBox error={m.error} />
        {m.isSuccess && <p className="text-sm text-green-800" role="status">Enregistré.</p>}
        {admin && (
          <Button type="submit" variant="primary" busy={m.isPending}>
            Enregistrer
          </Button>
        )}
      </form>
    </Card>
  );
}

export function Settings() {
  const me = useMe();
  const admin = me.data?.data.role === "ADMIN";
  const q = useQuery({ queryKey: ["settings"], queryFn: () => get<S>("/settings") });
  const d = q.data?.data;
  return (
    <>
      <PageTitle subtitle="Les secrets ne sont jamais affichés : seulement leur présence. Ils se configurent avec « wrangler secret put ».">Paramètres</PageTitle>
      {!admin && me.data && <Notice tone="warn">Lecture seule : rôle administrateur requis pour modifier.</Notice>}
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {d && (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Environnement et accès">
              <ul className="space-y-1 text-sm">
                <li>Environnement : {d.runtime.appEnv}</li>
                <li>Recherche configurée : {d.runtime.searchProvider} · IA : {d.runtime.aiProvider}</li>
                <li>Enrichissement automatique : {d.runtime.autoEnrichment ? "activé" : "désactivé"} · File Queues : {d.runtime.queueBound ? "liée" : "non liée"}</li>
                {Object.entries(d.secrets as Record<string, boolean>).map(([k, ok]) => (
                  <li key={k}>
                    <code>{k}</code> : {ok ? <Badge tone="green">configuré</Badge> : <Badge>non configuré</Badge>}
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="État des fournisseurs">
              <ul className="space-y-2 text-sm">
                {d.providers.map((p: S) => (
                  <li key={p.name}>
                    <strong>{p.name}</strong> {p.enabled ? <Badge tone="green">activé</Badge> : <Badge tone="red">désactivé</Badge>}
                    <div className="text-xs text-slate-700">{p.reason}</div>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
          <Sources sources={d.sources} admin={admin} />
          <div className="grid gap-4 lg:grid-cols-2">
            {Object.keys(SECTION).map((k) => (
              <SettingCard key={k + (d.settings._versions?.[k] ?? 0)} k={k} value={d.settings[k]} version={d.settings._versions?.[k]} admin={admin} />
            ))}
          </div>
          <Retention admin={admin} />
          {admin && <AuditLog />}
        </div>
      )}
    </>
  );
}

function Sources({ sources, admin }: { sources: S[]; admin: boolean }) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState<{ id: string; status: string; use: string } | null>(null);
  const m = useMutation({
    mutationFn: () => send("PATCH", `/sources/${edit!.id}`, { approvalStatus: edit!.status, permittedUse: edit!.use }),
    onSuccess: () => {
      setEdit(null);
      qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  return (
    <Card title="Sources et droits de réutilisation">
      <p className="mb-2 text-xs text-slate-600">Une source non approuvée n'est jamais exportée (champs masqués). Approuver seulement après lecture de la licence et des conditions.</p>
      <ul className="space-y-2 text-sm">
        {sources.map((s) => (
          <li key={s.id} className="rounded border border-slate-200 p-2">
            <strong>{s.name}</strong> <Badge tone={s.approval_status === "APPROVED" ? "green" : s.approval_status === "REJECTED" ? "red" : "amber"}>{s.approval_status}</Badge>
            {s.permitted_use && <div className="text-xs text-slate-700">Usage permis : {s.permitted_use}</div>}
            {s.terms_url && <div className="break-all text-xs text-slate-500">Conditions : {s.terms_url}</div>}
            {admin && (
              <Button className="mt-1" onClick={() => setEdit({ id: s.id, status: s.approval_status, use: s.permitted_use ?? "" })}>
                Modifier l'approbation
              </Button>
            )}
            {edit?.id === s.id && (
              <form
                className="mt-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  m.mutate();
                }}
              >
                <Select label="Statut" value={edit!.status} onChange={(e) => setEdit({ ...edit!, status: e.target.value })} options={["PENDING", "APPROVED", "REJECTED"].map((x) => ({ value: x, label: x }))} />
                <TextInput label="Usage permis et référence de la licence (10 caractères min.)" value={edit!.use} onChange={(e) => setEdit({ ...edit!, use: e.target.value })} required minLength={10} />
                <ErrorBox error={m.error} />
                <Button type="submit" variant="primary" busy={m.isPending}>
                  Enregistrer
                </Button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Retention({ admin }: { admin: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["retention"], queryFn: () => get<S>("/retention") });
  const purge = useMutation({ mutationFn: () => send<S>("POST", "/retention/purge-logs"), onSuccess: () => qc.invalidateQueries({ queryKey: ["retention"] }) });
  const d = q.data?.data;
  return (
    <Card title="Revue de rétention">
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error ?? purge.error} />
      {d && (
        <>
          <ul className="text-sm">
            <li>Prospects inactifs à revoir : {Array.isArray(d.inactiveProspects) ? d.inactiveProspects.length : d.inactiveProspects}</li>
            <li>Audits périmés : {d.staleAudits}</li>
            <li>Journaux à purger : {d.logsToPurge}</li>
          </ul>
          <p className="mt-1 text-xs text-slate-600">{d.note}</p>
          {admin && (
            <Button className="mt-2" onClick={() => purge.mutate()} busy={purge.isPending} disabled={!d.logsToPurge}>
              Purger les journaux expirés
            </Button>
          )}
          {purge.data && <p role="status" className="text-sm">{purge.data.data.deleted} entrée(s) supprimée(s).</p>}
        </>
      )}
    </Card>
  );
}

function AuditLog() {
  const q = useQuery({ queryKey: ["audit-log"], queryFn: () => get<S[]>("/audit-log?limit=50") });
  return (
    <Card title="Journal d'audit (50 derniers)">
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      <ul className="max-h-80 space-y-1 overflow-auto text-xs">
        {(q.data?.data ?? []).map((l) => (
          <li key={l.id}>
            <DateTime iso={l.created_at} /> · {l.action} · {l.entity_type} {l.entity_id ?? ""} · {l.actor_id ?? "système"}
          </li>
        ))}
      </ul>
    </Card>
  );
}
