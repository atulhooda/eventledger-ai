"use client";

import { useState } from "react";
import { useCan, useSession } from "@/lib/session";
import { PageHeader, Tabs } from "@/components/ui";
import {
  BusinessTab,
  BusinessesTab,
  CategoriesSettingsTab,
  DisplayTab,
  MoneyAccountsTab,
  TeamTab,
} from "@/components/settings/SettingsTabs";
import { AiUsageTab } from "@/components/settings/AiUsageTab";
import { useAiT } from "@/i18n/ai";

type Tab = "business" | "display" | "money" | "categories" | "team" | "ai" | "businesses";

export default function SettingsPage() {
  const { t } = useSession();
  const can = useCan();
  const aiT = useAiT();
  const [tab, setTab] = useState<Tab>("business");

  const options: { value: Tab; label: string }[] = [
    { value: "business", label: t("settings.tab.business") },
    { value: "display", label: t("settings.tab.display") },
    ...(can.manageAccounts ? [{ value: "money" as const, label: t("dash.cashBank") }] : []),
    { value: "categories", label: t("settings.tab.categories") },
    ...(can.manageOrg ? [{ value: "team" as const, label: t("settings.tab.team") }] : []),
    ...(can.manageOrg ? [{ value: "ai" as const, label: aiT("ai.usage.title") }] : []),
    { value: "businesses", label: t("settings.tab.businesses") },
  ];
  const active: Tab = options.some((o) => o.value === tab) ? tab : "business";

  return (
    <div>
      <PageHeader eyebrow={t("nav.settings")} title={t("page.settings.title")} sub={t("page.settings.sub")} />
      <Tabs value={active} onChange={setTab} options={options} />
      <div className="max-w-4xl">
        {active === "business" && <BusinessTab />}
        {active === "display" && <DisplayTab />}
        {active === "money" && <MoneyAccountsTab />}
        {active === "categories" && <CategoriesSettingsTab />}
        {active === "team" && <TeamTab />}
        {active === "ai" && <AiUsageTab />}
        {active === "businesses" && <BusinessesTab />}
      </div>
    </div>
  );
}
