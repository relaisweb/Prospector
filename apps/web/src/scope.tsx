/** Portée des données affichées : réelles ou démo. Jamais mélangées dans les KPI. */
import { createContext, useContext, useState, type ReactNode } from "react";

export type Scope = "real" | "demo";
const KEY = "rwp.scope";
const Ctx = createContext<{ scope: Scope; setScope: (s: Scope) => void }>({ scope: "real", setScope: () => {} });

export function ScopeProvider({ children }: { children: ReactNode }) {
  const [scope, set] = useState<Scope>(() => (localStorage.getItem(KEY) === "demo" ? "demo" : "real"));
  const setScope = (s: Scope) => {
    localStorage.setItem(KEY, s);
    set(s);
  };
  return <Ctx.Provider value={{ scope, setScope }}>{children}</Ctx.Provider>;
}
export const useScope = () => useContext(Ctx);

/** Filtres sauvegardés localement (§6). */
export function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, set] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`rwp.${key}`);
      return raw ? ({ ...initial, ...JSON.parse(raw) } as T) : initial;
    } catch {
      return initial;
    }
  });
  return [
    v,
    (n: T) => {
      localStorage.setItem(`rwp.${key}`, JSON.stringify(n));
      set(n);
    },
  ];
}
