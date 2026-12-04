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

type Tab = "business" | "display" | "money" | "categories" | "team" | "businesses";

export default function SettingsPage() {
  const { t } = useSession();
  const can = useCan();
  const [tab, setTab] = useState<Tab>("business");

  const options: { value: Tab; label: string }[] = [
    { value: "business", label: "Business" },
    { value: "display", label: "Display" },
    ...(can.manageAccounts ? [{ value: "money" as const, label: "Cash & bank" }] : []),
    { value: "categories", label: "Categories" },
    ...(can.manageOrg ? [{ value: "team" as const, label: "Team" }] : []),
    { value: "businesses", label: "Businesses" },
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
        {active === "businesses" && <BusinessesTab />}
      </div>
    </div>
  );
}
