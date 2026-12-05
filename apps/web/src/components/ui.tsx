/** Composants d'interface accessibles (libellés, focus, états vides/chargement/erreur). */
import { LABELS, formatCents, formatDateTime } from "@rwp/shared";
import { useId, type ButtonHTMLAttributes, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { errorMessage } from "../api";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function PageTitle({ children, actions, subtitle }: { children: ReactNode; actions?: ReactNode; subtitle?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold text-nuit-900">{children}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Card({ title, children, className, actions }: { title?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className={cx("rounded-lg border border-slate-200 bg-white p-4 shadow-sm", className)}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && (
            <h2 id={id} className="text-base font-semibold text-nuit-900">
              {title}
            </h2>
          )}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

type Variant = "primary" | "secondary" | "danger" | "ghost";
export function Button({ variant = "secondary", className, busy, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  const styles: Record<Variant, string> = {
    primary: "bg-accent-600 text-white hover:bg-accent-700 border-accent-700",
    secondary: "bg-white text-nuit-900 hover:bg-slate-100 border-slate-300",
    danger: "bg-red-700 text-white hover:bg-red-800 border-red-800",
    ghost: "bg-transparent text-accent-700 hover:bg-slate-100 border-transparent",
  };
  return (
    <button
      type="button"
      {...p}
      disabled={p.disabled || busy}
      aria-busy={busy || undefined}
      className={cx("inline-flex min-h-10 items-center justify-center gap-1 rounded-md border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50", styles[variant], className)}
    >
      {busy ? "…" : null}
      {children}
    </button>
  );
}

const inputCls = "mt-1 block w-full rounded-md border border-slate-400 bg-white px-2 py-1.5 text-sm text-slate-900 min-h-10";

export function Field({ label, hint, children, error }: { label: string; hint?: string; error?: string | null; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId();
  const hintId = hint || error ? `${id}-hint` : undefined;
  return (
    <div className="mb-3">
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      {children(id, hintId)}
      {hint && !error && (
        <p id={hintId} className="mt-1 text-xs text-slate-600">
          {hint}
        </p>
      )}
      {error && (
        <p id={hintId} className="mt-1 text-xs text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextInput({ label, hint, error, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string | null }) {
  return <Field label={label} hint={hint} error={error}>{(id, d) => <input id={id} aria-describedby={d} aria-invalid={!!error || undefined} className={inputCls} {...p} />}</Field>;
}
export function TextArea({ label, hint, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string }) {
  return <Field label={label} hint={hint}>{(id, d) => <textarea id={id} aria-describedby={d} className={inputCls} rows={3} {...p} />}</Field>;
}
export function Select({ label, hint, options, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; hint?: string; options: { value: string; label: string }[] }) {
  return (
    <Field label={label} hint={hint}>
      {(id, d) => (
        <select id={id} aria-describedby={d} className={inputCls} {...p}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
export function Checkbox({ label, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const id = useId();
  return (
    <div className="mb-2 flex items-center gap-2">
      <input id={id} type="checkbox" className="h-5 w-5 rounded border-slate-400" {...p} />
      <label htmlFor={id} className="text-sm text-slate-800">
        {label}
      </label>
    </div>
  );
}

export function Loading({ label = "Chargement…" }: { label?: string }) {
  return (
    <p role="status" aria-live="polite" className="py-6 text-center text-sm text-slate-600">
      {label}
    </p>
  );
}
export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div role="alert" className="my-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
      <p>{errorMessage(error)}</p>
      {onRetry && (
        <Button className="mt-2" onClick={onRetry}>
          Réessayer
        </Button>
      )}
    </div>
  );
}
export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warn" | "ok" }) {
  const t = { info: "border-blue-200 bg-blue-50 text-blue-950", warn: "border-amber-300 bg-amber-50 text-amber-950", ok: "border-green-300 bg-green-50 text-green-950" }[tone];
  return <div className={cx("my-3 rounded-md border p-3 text-sm", t)}>{children}</div>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">{children}</p>;
}

export function Badge({ children, tone = "slate", title }: { children: ReactNode; tone?: "slate" | "green" | "red" | "amber" | "blue" | "violet"; title?: string }) {
  const t = {
    slate: "bg-slate-100 text-slate-800 border-slate-300",
    green: "bg-green-50 text-green-900 border-green-300",
    red: "bg-red-50 text-red-900 border-red-300",
    amber: "bg-amber-50 text-amber-950 border-amber-300",
    blue: "bg-blue-50 text-blue-900 border-blue-300",
    violet: "bg-violet-50 text-violet-900 border-violet-300",
  }[tone];
  return (
    <span title={title} className={cx("inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium", t)}>
      {children}
    </span>
  );
}

export function DemoBadge({ isDemo }: { isDemo: unknown }) {
  return isDemo ? (
    <Badge tone="violet" title="Donnée fictive de démonstration">
      DÉMO
    </Badge>
  ) : null;
}

export function WebStatusBadge({ status, validated, confidence }: { status: string; validated?: unknown; confidence?: string | null }) {
  const tone = status === "OFFICIAL_SITE_FOUND" ? "green" : status === "NO_SITE_FOUND" || status === "SOCIAL_ONLY" ? "blue" : status === "ERROR" || status === "SITE_UNREACHABLE" ? "red" : status === "AMBIGUOUS" ? "amber" : "slate";
  const label = (LABELS.webStatus as Record<string, string>)[status] ?? status;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={tone}>{label}</Badge>
      {status !== "UNCHECKED" && (validated ? <Badge tone="green">validé</Badge> : <Badge tone="amber">non validé</Badge>)}
      {confidence && <span className="text-xs text-slate-600">confiance {confidence === "HIGH" ? "élevée" : confidence === "MEDIUM" ? "moyenne" : "faible"}</span>}
    </span>
  );
}

export function PriorityBadge({ priority, score, provisional }: { priority?: string | null; score?: number | null; provisional?: unknown }) {
  if (score === null || score === undefined) return <Badge>Non calculé</Badge>;
  const tone = priority === "A" ? "green" : priority === "B" ? "blue" : priority === "C" ? "amber" : "slate";
  return (
    <span className="inline-flex items-center gap-1">
      <Badge tone={tone} title={`Score ${score}/100`}>
        {priority ?? "?"} · {score}
      </Badge>
      {provisional ? <Badge tone="amber" title="Des informations sont inconnues : score provisoire">provisoire</Badge> : null}
    </span>
  );
}

export function StageBadge({ stage }: { stage?: string | null }) {
  if (!stage) return <span className="text-xs text-slate-500">—</span>;
  const tone = stage === "WON" ? "green" : stage === "LOST" ? "red" : stage === "ON_HOLD" ? "amber" : "blue";
  return <Badge tone={tone}>{(LABELS.stage as Record<string, string>)[stage] ?? stage}</Badge>;
}

export const Money = ({ cents }: { cents: number | null | undefined }) => <>{cents === null || cents === undefined ? "—" : formatCents(cents)}</>;
export const DateTime = ({ iso }: { iso: string | null | undefined }) => (iso ? <time dateTime={iso}>{formatDateTime(iso)}</time> : <>—</>);
export const microsToCad = (m: number) => `${(m / 1_000_000).toLocaleString("fr-CA", { style: "currency", currency: "CAD", minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <p className="text-xs uppercase tracking-wide text-slate-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-nuit-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-600">{hint}</p>}
    </div>
  );
}

export function Dialog({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-2 sm:items-center" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={id} className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-lg bg-white p-4 shadow-xl">
        <div className="mb-3 flex items-start justify-between gap-2">
          <h2 id={id} className="text-lg font-semibold text-nuit-900">
            {title}
          </h2>
          <Button variant="ghost" onClick={onClose} aria-label="Fermer" autoFocus>
            ✕
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Table({ caption, head, children }: { caption: string; head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-slate-50">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="px-3 py-2 text-left font-semibold text-slate-700">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}
export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => <td className={cx("px-3 py-2 align-top", className)}>{children}</td>;

export function Pct({ v }: { v: { value: number | null; numerator: number; denominator: number; definition?: string } }) {
  return (
    <span title={v.definition}>
      {v.value === null ? "n.d." : `${(v.value * 100).toFixed(1)} %`} <span className="text-xs text-slate-600">({v.numerator}/{v.denominator})</span>
    </span>
  );
}

/** N'accepte que http(s) pour les liens externes (pas de javascript:, data:, etc.). */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Convertit une valeur <input type="datetime-local"> (heure locale) en ISO UTC. */
export function localInputToIso(v: string): string {
  return new Date(v).toISOString();
}
export function isoToLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
