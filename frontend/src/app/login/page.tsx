"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { AUTH_MODE, getSupabase, useSession } from "@/lib/session";
import { Button, Field, Input, Label, Segmented } from "@/components/ui";
import { Logo } from "@/components/shell/Logo";

const DEMO_USERS = [
  { id: "00000000-0000-4000-8000-000000000001", name: "Aarav Kulkarni", role: "owner" },
] as const;

export default function LoginPage() {
  const { ready, token, signInDev, signInPassword, t } = useSession();
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [customId, setCustomId] = useState("");
  const [loginId, setLoginId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "neg" | "pos"; text: string } | null>(null);

  useEffect(() => {
    if (ready && token) router.replace("/");
  }, [ready, token, router]);

  async function supabaseAuth() {
    setBusy(true);
    setMsg(null);
    try {
      const sb = getSupabase();
      const res =
        mode === "signin"
          ? await sb.auth.signInWithPassword({ email, password })
          : await sb.auth.signUp({ email, password });
      if (res.error) throw res.error;
      if (mode === "signup" && !res.data.session) setMsg({ tone: "pos", text: t("login.checkEmail") });
    } catch (e) {
      setMsg({ tone: "neg", text: e instanceof Error ? e.message : t("login.failed") });
    } finally {
      setBusy(false);
    }
  }

  async function passwordAuth() {
    setBusy(true);
    setMsg(null);
    try {
      await signInPassword(loginId.trim(), password);
    } catch (e) {
      const text =
        e instanceof ApiError && e.status === 401
          ? t("login.wrong")
          : e instanceof ApiError && e.status === 429
            ? t("login.tooMany")
            : e instanceof Error
              ? e.message
              : t("login.failed");
      setMsg({ tone: "neg", text });
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  async function magicLink() {
    setBusy(true);
    setMsg(null);
    const { error } = await getSupabase().auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin } });
    setBusy(false);
    setMsg(error ? { tone: "neg", text: error.message } : { tone: "pos", text: t("login.linkSent") });
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <div className="hidden flex-col justify-between bg-sidebar p-12 text-white lg:flex">
        <Logo />
        <div>
          <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.24em] text-[#8a8a8a]">
            <span className="size-1.5 rounded-full bg-pos" /> {t("login.eyebrow")}
          </div>
          <h1 className="mt-4 text-[56px] font-extrabold leading-[1] tracking-[-0.04em]">
            {t("login.hero1")}
            <br />
            {t("login.hero2")}<span className="text-brand">.</span>
          </h1>
          <p className="mt-5 max-w-md text-[17px] text-[#b5b5b5]">
            {t("login.tagline")}
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.24em] text-[#8a8a8a]">
          <span className="size-1.5 rounded-full bg-brand" /> {t("nav.poweredBy")}
        </div>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md">
          <div className="mb-10 lg:hidden">
            <div className="inline-flex rounded-2xl bg-sidebar px-4 py-3">
              <Logo />
            </div>
          </div>
          <Label dot="brand">{t("login.signIn")}</Label>
          <h2 className="mt-3 text-[40px] font-extrabold tracking-[-0.035em]">
            {t("login.welcome")}<span className="text-brand">.</span>
          </h2>

          {AUTH_MODE === "password" ? (
            <form
              className="mt-8 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void passwordAuth();
              }}
            >
              <Field label={t("login.userId")}>
                <Input
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  autoFocus
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                />
              </Field>
              <Field label={t("login.password")}>
                <Input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!loginId.trim() || !password}>
                {t("login.signIn")}
              </Button>
            </form>
          ) : AUTH_MODE === "dev" ? (
            <div className="mt-8 space-y-4">
              <div className="rounded-2xl border border-warn/40 bg-warn-soft px-4 py-3 text-[14px] text-warn">
                <b>{t("login.devTitle")}</b> {t("login.devBody")}
              </div>
              <div className="space-y-2">
                {DEMO_USERS.map((u) => (
                  <button
                    key={u.id}
                    onClick={() => signInDev(u.id)}
                    className="flex w-full items-center justify-between rounded-2xl border border-line bg-card px-5 py-4 text-left shadow-card transition hover:border-brand"
                  >
                    <span>
                      <span className="block text-[16px] font-semibold">{u.name}</span>
                      <span className="block text-[13.5px] text-muted">
                        {t("login.demoBusiness")} · {t(`role.${u.role}`)}
                      </span>
                    </span>
                    <span className="font-mono text-[11.5px] uppercase tracking-[0.2em] text-brand">{t("login.continue")}</span>
                  </button>
                ))}
              </div>
              <Field label={t("login.orUserId")} hint={t("login.userIdHint")}>
                <div className="flex gap-2">
                  <Input value={customId} onChange={(e) => setCustomId(e.target.value.trim())} placeholder="uuid" />
                  <Button variant="dark" disabled={!/^[0-9a-f-]{36}$/i.test(customId)} onClick={() => signInDev(customId)}>
                    {t("login.go")}
                  </Button>
                </div>
              </Field>
            </div>
          ) : (
            <form
              className="mt-8 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void supabaseAuth();
              }}
            >
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { value: "signin", label: t("login.signIn") },
                  { value: "signup", label: t("login.createAccount") },
                ]}
              />
              <Field label={t("common.email")}>
                <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label={t("login.password")}>
                <Input
                  type="password"
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <Button type="submit" size="lg" className="w-full" loading={busy}>
                {mode === "signin" ? t("login.signIn") : t("login.createAccount")}
              </Button>
              <Button type="button" variant="ghost" className="w-full" disabled={!email || busy} onClick={() => void magicLink()}>
                {t("login.magicLink")}
              </Button>
            </form>
          )}
          {msg && (
            <div className={`mt-4 rounded-xl px-4 py-3 text-[14px] ${msg.tone === "neg" ? "bg-neg-soft text-neg" : "bg-pos-soft text-pos"}`}>
              {msg.text}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
