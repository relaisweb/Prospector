import { FIELD_LABELS, TARGET_FIELDS, detectDelimiter, detectEncoding, suggestMapping, validateMapping, type TargetField } from "@rwp/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { get, send } from "../api";
import { COUNTER_LABELS } from "./Dashboard";
import { Badge, Button, Card, DateTime, DemoBadge, Empty, ErrorBox, Loading, Notice, PageTitle, Select, Table, Td } from "../components/ui";

type I = Record<string, any>;

/** Découpe une ligne d'en-têtes CSV (guillemets gérés). */
function splitHeader(line: string, d: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (ch === d && !q) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Aperçu local : le fichier est lu dans le navigateur (64 Kio) et n'est jamais envoyé. */
function LocalPreview() {
  const [info, setInfo] = useState<{ name: string; encoding: string; delimiter: string; headers: string[]; rows: number } | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<TargetField, string>>>({});
  const [excluded, setExcluded] = useState<string[]>([]);
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const buf = new Uint8Array(await f.slice(0, 65_536).arrayBuffer());
    const encoding = detectEncoding(buf);
    const text = new TextDecoder(encoding).decode(buf).replace(/^\uFEFF/, "");
    const lines = text.split(/\r?\n/);
    const delimiter = detectDelimiter(lines[0] ?? "");
    const headers = splitHeader(lines[0] ?? "", delimiter);
    const s = suggestMapping(headers);
    setInfo({ name: f.name, encoding, delimiter, headers, rows: Math.max(0, lines.filter(Boolean).length - 1) });
    setMapping(s.mapping);
    setExcluded(s.excludedHeaders);
  };
  const check = info ? validateMapping(info.headers, mapping) : null;
  const cli = info
    ? `npm run import:rbq -- dry-run "${info.name}" ${Object.entries(mapping)
        .filter(([, v]) => v)
        .map(([k, v]) => `--map "${k}=${v}"`)
        .join(" ")}`
    : "";
  return (
    <Card title="Aperçu et correspondance des colonnes (local)">
      <p className="mb-2 text-sm text-slate-700">Le fichier est analysé dans votre navigateur (premiers 64 Kio) et n'est pas téléversé. L'import réel passe par le CLI, en flux et par lots reprenables.</p>
      <label className="block text-sm font-medium">
        Fichier CSV
        <input type="file" accept=".csv,text/csv" className="mt-1 block text-sm" onChange={(e) => onFile(e.target.files?.[0])} />
      </label>
      {info && (
        <div className="mt-3">
          <p className="text-sm">
            {info.name} · encodage détecté <strong>{info.encoding}</strong> · séparateur <code>{info.delimiter === "\t" ? "tabulation" : info.delimiter}</code> · {info.headers.length} colonnes · ≈{info.rows} lignes dans l'échantillon
          </p>
          {excluded.length > 0 && <Notice tone="warn">Colonnes exclues (données personnelles ou non nécessaires) : {excluded.join(", ")}</Notice>}
          <div className="grid gap-x-3 sm:grid-cols-2 lg:grid-cols-3">
            {TARGET_FIELDS.map((f) => (
              <Select
                key={f}
                label={FIELD_LABELS[f]}
                value={mapping[f] ?? ""}
                onChange={(e) => setMapping({ ...mapping, [f]: e.target.value || undefined })}
                options={[{ value: "", label: "— non mappé —" }, ...info.headers.filter((h) => !excluded.includes(h)).map((h) => ({ value: h, label: h }))]}
              />
            ))}
          </div>
          {check && !check.ok ? <Notice tone="warn">{check.message}</Notice> : <Notice tone="ok">Correspondance valide. Commande de simulation :</Notice>}
          {check?.ok && <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-50">{cli}</pre>}
        </div>
      )}
    </Card>
  );
}

export function Imports() {
  const q = useQuery({ queryKey: ["imports"], queryFn: () => get<I[]>("/imports") });
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <>
      <PageTitle subtitle="Les imports se font par le CLI (flux, lots idempotents, reprise). Aucune donnée réelle n'est importée sans autorisation documentée de la source.">Imports</PageTitle>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Instructions CLI">
          <ol className="ml-4 list-decimal space-y-1 text-sm">
            <li>Vérifiez la licence et les conditions de la source (Paramètres → Sources).</li>
            <li>
              Inspection : <code>npm run import:rbq -- inspect chemin.csv</code>
            </li>
            <li>
              Simulation sans écriture : <code>npm run import:rbq -- dry-run chemin.csv --map rbq_number="…" --map legal_name="…"</code>
            </li>
            <li>
              Application : <code>npm run import:rbq -- apply chemin.csv --snapshot PARTIAL --map …</code> (ajoutez <code>--confirm-full</code> pour un instantané complet).
            </li>
            <li>En cas d'interruption, relancez la même commande : l'import reprend au dernier lot validé.</li>
          </ol>
          <p className="mt-2 text-xs text-slate-600">
            Fichier de test synthétique : <code>tests/fixtures/rbq-synthetique-100.csv</code> (ajoutez <code>--demo</code>).
          </p>
        </Card>
        <LocalPreview />
      </div>
      <h2 className="mb-2 mt-6 text-lg font-semibold text-nuit-900">Historique</h2>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      {q.data && q.data.data.length === 0 && <Empty>Aucun import.</Empty>}
      {q.data && q.data.data.length > 0 && (
        <Table caption="Imports" head={["Démarré", "Source", "Type", "État", "Progression", "Compteurs", "Détail"]}>
          {q.data.data.map((i) => (
            <tr key={i.id}>
              <Td>
                <DateTime iso={i.started_at} /> <DemoBadge isDemo={i.is_demo} />
              </Td>
              <Td>{i.source_name}</Td>
              <Td>{i.snapshot_type === "FULL" ? "Complet" : "Partiel"}</Td>
              <Td>
                <Badge tone={i.status === "COMPLETED" ? "green" : i.status === "FAILED" || i.status === "CANCELLED" ? "red" : "amber"}>{i.status}</Badge>
              </Td>
              <Td>
                lot {i.checkpoint + 1}/{i.expected_batches ?? "?"}
              </Td>
              <Td className="text-xs">{Object.entries(i.counters ?? {}).map(([k, v]) => `${COUNTER_LABELS[k] ?? k} : ${v}`).join(" · ")}</Td>
              <Td>
                <Button onClick={() => setOpenId(openId === i.id ? null : i.id)} aria-expanded={openId === i.id}>
                  {openId === i.id ? "Masquer" : "Voir"}
                </Button>
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {openId && <ImportDetail id={openId} />}
    </>
  );
}

function ImportDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["import", id], queryFn: () => get<I>(`/imports/${id}`) });
  const cancel = useMutation({ mutationFn: () => send("POST", `/imports/${id}/cancel`), onSuccess: () => qc.invalidateQueries() });
  const i = q.data?.data;
  return (
    <Card title="Rapport d'import" className="mt-4">
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error ?? cancel.error} />
      {i && (
        <>
          <p className="mb-2 text-sm">
            Fichier {i.file_name ?? "—"} · empreinte <code className="break-all">{i.checksum}</code> · date source {i.source_date ?? "inconnue"}
          </p>
          {i.status === "RUNNING" && (
            <Button variant="danger" onClick={() => cancel.mutate()} busy={cancel.isPending}>
              Annuler l'import
            </Button>
          )}
          <h3 className="mt-3 font-medium">Erreurs par code</h3>
          {i.errorCounts.length === 0 ? (
            <p className="text-sm text-slate-600">Aucune erreur.</p>
          ) : (
            <ul className="text-sm">
              {i.errorCounts.map((e: I) => (
                <li key={e.error_code}>
                  {e.error_code} : {e.n}
                </li>
              ))}
            </ul>
          )}
          {i.errors.length > 0 && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer">Détail (200 premières, expurgé)</summary>
              <ul className="ml-4 list-disc">
                {i.errors.map((e: I) => (
                  <li key={e.row_number + e.error_code}>
                    Ligne {e.row_number} — {e.error_code} : {e.sanitized_detail}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <h3 className="mt-3 font-medium">Revues créées</h3>
          {i.reviews.length === 0 ? (
            <p className="text-sm text-slate-600">Aucune.</p>
          ) : (
            <ul className="text-sm">
              {i.reviews.map((r: I) => (
                <li key={r.id}>
                  <Badge tone="amber">{r.kind}</Badge>{" "}
                  {r.company_id && (
                    <Link className="text-accent-700 underline" to={`/prospects/${r.company_id}`}>
                      fiche
                    </Link>
                  )}{" "}
                  · {r.status}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
