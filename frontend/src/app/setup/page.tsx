"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { Lang } from "@/lib/types";
import { Button, Card, Field, Input, Label, Segmented } from "@/components/ui";
import { LogoMark } from "@/components/shell/Logo";

export default function SetupPage() {
  const { ready, token, selectOrg, logout, t } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [gst, setGst] = useState<"no" | "yes">("no");
  const [gstin, setGstin] = useState("");
  const [lang, setLang] = useState<Lang>("en");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (ready && !token) router.replace("/login");
  }, [ready, token, router]);

  const create = useMutation({
    mutationFn: () =>
      api.createOrg({
        name: name.trim(),
        city: city.trim() || null,
        state: state.trim() || null,
        gst_registered: gst === "yes",
        gstin: gst === "yes" ? gstin.trim() || null : null,
        default_language: lang,
      }),
    onSuccess: async (org) => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      selectOrg(org.id);
      router.replace("/");
    },
    onError: (e) => setError(e instanceof Error ? e.message : t("setup.couldNotCreate")),
  });

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-lg">
        <LogoMark className="mb-8 size-10" />
        <Label dot="brand">{t("setup.eyebrow")}</Label>
        <h1 className="mt-3 text-[44px] font-extrabold leading-none tracking-[-0.035em]">
          {t("setup.title")}<span className="text-brand">.</span>
        </h1>
        <p className="mt-3 text-[16px] text-muted">
          {t("setup.sub")}
        </p>
        <Card className="mt-8 space-y-5 p-6">
          <Field label={t("setup.name")} required>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("setup.namePh")} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("common.city")}>
              <Input value={city} onChange={(e) => setCity(e.target.value)} />
            </Field>
            <Field label={t("setup.state")}>
              <Input value={state} onChange={(e) => setState(e.target.value)} />
            </Field>
          </div>
          <Field label={t("setup.gst")}>
            <Segmented
              value={gst}
              onChange={setGst}
              options={[
                { value: "no", label: t("common.no") },
                { value: "yes", label: t("common.yes") },
              ]}
            />
          </Field>
          {gst === "yes" && (
            <Field label={t("common.gstin")}>
              <Input maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} />
            </Field>
          )}
          <Field label={t("setup.language")}>
            <Segmented
              value={lang}
              onChange={setLang}
              options={[
                { value: "en", label: "English" },
                { value: "hi", label: "हिन्दी" },
                { value: "mr", label: "मराठी" },
              ]}
            />
          </Field>
          {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] text-neg">{error}</div>}
          <Button size="lg" className="w-full" disabled={name.trim().length < 2} loading={create.isPending} onClick={() => create.mutate()}>
            {t("setup.create")}
          </Button>
        </Card>
        <button onClick={() => void logout()} className="mt-4 text-[14px] text-muted hover:text-ink">
          {t("setup.signOut")}
        </button>
      </div>
    </div>
  );
}
