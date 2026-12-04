"use client";

import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { api, setSession, setUnauthorizedHandler } from "./api";
import type { Lang, Me, Org, Role } from "./types";
import { translate, type Key } from "@/i18n/dict";

export const AUTH_MODE = (process.env.NEXT_PUBLIC_AUTH_MODE || "dev") as "dev" | "supabase" | "password";
/** Modes where our own token lives in localStorage (Supabase keeps its own session). */
const LOCAL_TOKEN = AUTH_MODE !== "supabase";
const STORE = "engageo.session.v1";
const PREFS = "engageo.prefs.v1";

let supabase: SupabaseClient | null = null;
export function getSupabase(): SupabaseClient {
  if (!supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error("Supabase is not configured (NEXT_PUBLIC_SUPABASE_URL / ANON_KEY).");
    supabase = createClient(url, key);
  }
  return supabase;
}

type Prefs = { lang: Lang; mode: "simple" | "advanced"; theme: "light" | "dark" };
const DEFAULT_PREFS: Prefs = { lang: "en", mode: "simple", theme: "light" };

interface SessionCtx {
  ready: boolean;
  token: string | null;
  orgId: string | null;
  me: Me | undefined;
  meLoading: boolean;
  org: Org | null;
  role: Role | null;
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  signInDev: (userId: string) => void;
  signInPassword: (username: string, password: string) => Promise<void>;
  selectOrg: (orgId: string) => void;
  logout: () => Promise<void>;
  t: (key: Key) => string;
  advanced: boolean;
}

const Ctx = createContext<SessionCtx | null>(null);

function load<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(key) || "{}") };
  } catch {
    return fallback;
  }
}

const noopSubscribe = () => () => {};

function SessionInner({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  // false during SSR and the hydration render, true afterwards. Everything that depends on
  // browser storage is gated behind `ready`, so server and client markup always match.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [stored] = useState(() => load<{ token: string | null; orgId: string | null }>(STORE, { token: null, orgId: null }));
  const [token, setToken] = useState<string | null>(LOCAL_TOKEN ? stored.token : null);
  const [chosenOrg, setChosenOrg] = useState<string | null>(stored.orgId);
  const [prefs, setPrefsState] = useState<Prefs>(() => load<Prefs>(PREFS, DEFAULT_PREFS));
  const [sbChecked, setSbChecked] = useState(LOCAL_TOKEN);

  useEffect(() => {
    if (AUTH_MODE !== "supabase") return;
    const sb = getSupabase();
    sb.auth.getSession().then(({ data }) => {
      setToken(data.session?.access_token ?? null);
      setSbChecked(true);
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, sess) => setToken(sess?.access_token ?? null));
    return () => sub.subscription.unsubscribe();
  }, []);

  const ready = hydrated && sbChecked;
  const meQ = useQuery({ queryKey: ["me", token], queryFn: api.me, enabled: ready && !!token, retry: false });

  // Active org = the chosen one if the user still belongs to it, else their first business.
  const memberships = meQ.data?.memberships;
  const orgId = memberships
    ? (memberships.find((m) => m.org.id === chosenOrg)?.org.id ?? memberships[0]?.org.id ?? null)
    : chosenOrg;

  // Keep the API client's headers in step with React state. Idempotent assignment to a module
  // variable (not React state), done during render so no child query can run without it.
  setSession({ token, orgId });

  useEffect(() => {
    if (!hydrated) return;
    localStorage.setItem(STORE, JSON.stringify({ token: LOCAL_TOKEN ? token : null, orgId }));
  }, [hydrated, token, orgId]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", prefs.theme === "dark");
    document.documentElement.lang = prefs.lang;
  }, [prefs.theme, prefs.lang]);

  const logout = useCallback(async () => {
    if (AUTH_MODE === "supabase") await getSupabase().auth.signOut();
    setToken(null);
    setChosenOrg(null);
    setSession({ token: null, orgId: null });
    qc.clear();
  }, [qc]);

  useEffect(() => {
    setUnauthorizedHandler(() => void logout());
  }, [logout]);

  const value = useMemo<SessionCtx>(() => {
    const membership = meQ.data?.memberships.find((m) => m.org.id === orgId);
    return {
      ready,
      token,
      orgId,
      me: meQ.data,
      meLoading: meQ.isLoading,
      org: membership?.org ?? null,
      role: membership?.role ?? null,
      prefs,
      advanced: prefs.mode === "advanced",
      setPrefs: (p) =>
        setPrefsState((prev) => {
          const next = { ...prev, ...p };
          localStorage.setItem(PREFS, JSON.stringify(next));
          return next;
        }),
      signInDev: (userId) => setToken(`dev:${userId}`),
      signInPassword: async (username, password) => {
        const res = await api.login(username, password);
        setToken(res.access_token);
      },
      selectOrg: (id) => {
        setChosenOrg(id);
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      },
      logout,
      t: (key) => translate(prefs.lang, key),
    };
  }, [ready, token, orgId, meQ.data, meQ.isLoading, prefs, logout, qc]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 20_000, refetchOnWindowFocus: false, retry: 1 } },
      }),
  );
  return (
    <QueryClientProvider client={qc}>
      <SessionInner>{children}</SessionInner>
    </QueryClientProvider>
  );
}

export function useSession(): SessionCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useSession outside Providers");
  return c;
}

/** Permission helpers mirroring backend ROLE_PERMISSIONS (server enforces; UI only hides). */
export function useCan() {
  const { role } = useSession();
  return {
    writeTxn: !!role,
    reverse: role === "owner" || role === "accountant",
    manageEvents: role === "owner" || role === "manager",
    manageParties: !!role,
    viewAccounting: role === "owner" || role === "accountant",
    manageAccounts: role === "owner" || role === "accountant",
    manageOrg: role === "owner",
  };
}
