import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { get } from "../api";
import { useScope } from "../scope";
import { cx } from "./ui";

const NAV = [
  { to: "/", label: "Tableau de bord", end: true },
  { to: "/daily", label: "Ma journée" },
  { to: "/prospects", label: "Prospects" },
  { to: "/pipeline", label: "Pipeline" },
  { to: "/tasks", label: "Tâches" },
  { to: "/jobs", label: "Recherches et audits" },
  { to: "/imports", label: "Imports" },
  { to: "/offers", label: "Offres" },
  { to: "/reports", label: "Rapports" },
  { to: "/settings", label: "Paramètres" },
];

export interface Me {
  id: string;
  email: string;
  role: "ADMIN" | "SALES";
  devMode: boolean;
  appEnv: string;
}

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/me"), staleTime: 5 * 60_000 });
}

function ScopeSwitch() {
  const { scope, setScope } = useScope();
  return (
    <fieldset className="flex items-center gap-1 rounded-md border border-white/30 p-0.5 text-xs">
      <legend className="sr-only">Données affichées</legend>
      {(["real", "demo"] as const).map((s) => (
        <label key={s} className={cx("cursor-pointer rounded px-2 py-1", scope === s ? (s === "demo" ? "bg-violet-200 text-violet-950" : "bg-white text-nuit-900") : "text-white")}>
          <input type="radio" name="scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="sr-only" />
          {s === "real" ? "Réelles" : "Démo"}
        </label>
      ))}
    </fieldset>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <ul className="space-y-1">
      {NAV.map((n) => (
        <li key={n.to}>
          <NavLink
            to={n.to}
            end={n.end}
            onClick={onNavigate}
            className={({ isActive }) => cx("block rounded-md px-3 py-2 text-sm", isActive ? "bg-white/15 font-semibold text-white" : "text-slate-200 hover:bg-white/10")}
          >
            {n.label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

export function Layout() {
  const me = useMe();
  const { scope } = useScope();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  // Focus sur le contenu après une navigation (pas au premier chargement : le lien d'évitement reste premier).
  const firstPath = useRef(loc.pathname);
  useEffect(() => {
    setOpen(false);
    if (loc.pathname !== firstPath.current) {
      firstPath.current = "";
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [loc.pathname]);
  const user = me.data?.data;
  return (
    <div className="min-h-screen md:flex">
      <a href="#contenu" className="sr-only-focusable fixed left-2 top-2 z-50 rounded bg-white px-3 py-2 text-nuit-900">
        Aller au contenu
      </a>
      <aside className="hidden w-60 shrink-0 bg-nuit-900 p-4 md:block" aria-label="Navigation principale">
        <p className="mb-1 text-lg font-semibold text-white">Relais Web</p>
        <p className="mb-4 text-xs text-slate-300">Prospecteur privé</p>
        <nav>
          <NavList />
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-2 bg-nuit-800 px-4 py-2 text-white">
          <div className="flex items-center gap-2 md:hidden">
            <button type="button" className="min-h-10 rounded border border-white/40 px-3" aria-expanded={open} aria-controls="nav-mobile" onClick={() => setOpen((o) => !o)}>
              Menu
            </button>
            <span className="font-semibold">Relais Web</span>
          </div>
          <div className="flex items-center gap-3">
            <ScopeSwitch />
            {user && (
              <span className="hidden text-xs text-slate-200 sm:inline">
                {user.email} · {user.role === "ADMIN" ? "admin" : "ventes"}
              </span>
            )}
          </div>
        </header>
        {open && (
          <nav id="nav-mobile" className="bg-nuit-900 p-3 md:hidden" aria-label="Navigation mobile">
            <NavList onNavigate={() => setOpen(false)} />
          </nav>
        )}
        {user?.devMode && (
          <p className="bg-amber-100 px-4 py-1 text-xs text-amber-950" role="note">
            Mode développement local : authentification simulée ({user.appEnv}). Impossible en production.
          </p>
        )}
        {scope === "demo" && (
          <p className="bg-violet-100 px-4 py-1 text-xs text-violet-950" role="note">
            Vous consultez des <strong>données fictives de démonstration</strong>. Elles ne sont jamais comptées dans les indicateurs réels.
          </p>
        )}
        {me.error && (
          <p role="alert" className="bg-red-100 px-4 py-2 text-sm text-red-900">
            Accès non autorisé ou serveur indisponible. Connectez-vous via Cloudflare Access.
          </p>
        )}
        <main id="contenu" ref={mainRef} tabIndex={-1} className="mx-auto w-full max-w-7xl flex-1 p-4 outline-none md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
