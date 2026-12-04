"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AUTH_MODE, getSupabase, useSession } from "@/lib/session";
import { Button, Field, Input, Label, Segmented } from "@/components/ui";
import { Logo } from "@/components/shell/Logo";

const DEMO_USERS = [
  { id: "00000000-0000-4000-8000-000000000001", name: "Aarav Kulkarni", role: "Owner" },
  { id: "00000000-0000-4000-8000-000000000002", name: "Priya Nair", role: "Manager" },
  { id: "00000000-0000-4000-8000-000000000003", name: "CA Vikram Rao", role: "Accountant" },
];

export default function LoginPage() {
  const { ready, token, signInDev } = useSession();
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [customId, setCustomId] = useState("");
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
      if (mode === "signup" && !res.data.session) setMsg({ tone: "pos", text: "Check your email to confirm your account." });
    } catch (e) {
      setMsg({ tone: "neg", text: e instanceof Error ? e.message : "Sign-in failed" });
    } finally {
      setBusy(false);
    }
  }

  async function magicLink() {
    setBusy(true);
    setMsg(null);
    const { error } = await getSupabase().auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin } });
    setBusy(false);
    setMsg(error ? { tone: "neg", text: error.message } : { tone: "pos", text: "We sent you a sign-in link." });
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <div className="hidden flex-col justify-between bg-sidebar p-12 text-white lg:flex">
        <Logo />
        <div>
          <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.24em] text-[#8a8a8a]">
            <span className="size-1.5 rounded-full bg-pos" /> Event accounts
          </div>
          <h1 className="mt-4 text-[56px] font-extrabold leading-[1] tracking-[-0.04em]">
            Every rupee,
            <br />
            every event<span className="text-brand">.</span>
          </h1>
          <p className="mt-5 max-w-md text-[17px] text-[#b5b5b5]">
            Expenses, client payments, vendor bills and event profit — as easy as sending a WhatsApp message.
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.24em] text-[#8a8a8a]">
          <span className="size-1.5 rounded-full bg-brand" /> Powered by Engageo
        </div>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md">
          <div className="mb-10 lg:hidden">
            <div className="inline-flex rounded-2xl bg-sidebar px-4 py-3">
              <Logo />
            </div>
          </div>
          <Label dot="brand">Sign in</Label>
          <h2 className="mt-3 text-[40px] font-extrabold tracking-[-0.035em]">
            Welcome back<span className="text-brand">.</span>
          </h2>

          {AUTH_MODE === "dev" ? (
            <div className="mt-8 space-y-4">
              <div className="rounded-2xl border border-warn/40 bg-warn-soft px-4 py-3 text-[14px] text-warn">
                <b>Development sign-in (mock).</b> Real sign-in uses Supabase — set AUTH_MODE=supabase on both apps. This
                mode is refused in production.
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
                      <span className="block text-[13.5px] text-muted">Demo business · {u.role}</span>
                    </span>
                    <span className="font-mono text-[11.5px] uppercase tracking-[0.2em] text-brand">Continue →</span>
                  </button>
                ))}
              </div>
              <Field label="Or a user ID" hint="Any user that exists in the dev database">
                <div className="flex gap-2">
                  <Input value={customId} onChange={(e) => setCustomId(e.target.value.trim())} placeholder="uuid" />
                  <Button variant="dark" disabled={!/^[0-9a-f-]{36}$/i.test(customId)} onClick={() => signInDev(customId)}>
                    Go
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
                  { value: "signin", label: "Sign in" },
                  { value: "signup", label: "Create account" },
                ]}
              />
              <Field label="Email">
                <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Password">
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
                {mode === "signin" ? "Sign in" : "Create account"}
              </Button>
              <Button type="button" variant="ghost" className="w-full" disabled={!email || busy} onClick={() => void magicLink()}>
                Email me a sign-in link instead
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
