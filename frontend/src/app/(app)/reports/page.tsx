"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { todayISO } from "@/lib/format";
import { useCan, useSession } from "@/lib/session";
import { Input, PageHeader, Pills, Skeleton, Tabs } from "@/components/ui";
import { fyLabel, resolveRange, type RangeKey } from "@/components/reports/range";
import {
  BalanceSheetTab,
  CashFlowTab,
  CategoriesTab,
  EventsTab,
  LedgerTab,
  OutstandingTab,
  OverviewTab,
  PartiesTab,
  ProfitLossTab,
  TrialBalanceTab,
} from "@/components/reports/ReportTabs";

type Tab =
  | "overview"
  | "events"
  | "categories"
  | "vendors"
  | "clients"
  | "receivable"
  | "payable"
  | "cashflow"
  | "pl"
  | "bs"
  | "tb"
  | "ledger";

const BASIC: Tab[] = ["overview", "events", "categories", "vendors", "clients", "receivable", "payable", "cashflow"];
const ADVANCED: Tab[] = ["pl", "bs", "tb", "ledger"];
// Tabs whose figures depend on the selected date range.
const RANGED: Tab[] = ["overview", "categories", "vendors", "clients", "cashflow", "pl", "bs", "tb", "ledger"];

export default function ReportsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <KeyedReports />
    </Suspense>
  );
}

/** Following a new ?tab= link (e.g. from the assistant) switches tabs even when already here. */
function KeyedReports() {
  const params = useSearchParams();
  return <Reports key={params.get("tab") ?? ""} />;
}

function Reports() {
  const { t, org, advanced } = useSession();
  const can = useCan();
  const params = useSearchParams();
  const showAdvanced = can.viewAccounting && advanced;
  const allowed = showAdvanced ? [...BASIC, ...ADVANCED] : BASIC;

  const initial = params.get("tab") as Tab | null;
  const [picked, setPicked] = useState<Tab>(initial && allowed.includes(initial) ? initial : "overview");
  // If the user switches to simple mode while on an advanced tab, fall back to overview.
  const tab: Tab = allowed.includes(picked) ? picked : "overview";

  const [rangeKey, setRangeKey] = useState<RangeKey>("fy");
  const [custom, setCustom] = useState(() => {
    const today = todayISO();
    return { from: `${today.slice(0, 8)}01`, to: today };
  });
  const range = resolveRange(rangeKey, org?.fy_start_month ?? 4, custom);
  const asOf = range.to;
  const fyNow = fyLabel(resolveRange("fy", org?.fy_start_month ?? 4, custom).from, t);
  const fyLast = fyLabel(resolveRange("last_fy", org?.fy_start_month ?? 4, custom).from, t);

  const labels: Record<Tab, string> = {
    overview: t("rep.overview"),
    events: t("nav.events"),
    categories: t("rep.tab.categories"),
    vendors: t("nav.vendors"),
    clients: t("nav.clients"),
    receivable: t("money.toReceive"),
    payable: t("money.toPay"),
    cashflow: t("rep.cashFlow"),
    pl: t("rep.tab.pl"),
    bs: t("rep.tab.bs"),
    tb: t("rep.tab.tb"),
    ledger: t("rep.tab.ledger"),
  };

  return (
    <div>
      <PageHeader eyebrow={t("nav.reports")} title={t("page.reports.title")} sub={t("page.reports.sub")} />
      <div className="no-print">
        <Tabs value={tab} onChange={setPicked} options={allowed.map((v) => ({ value: v, label: labels[v] }))} />
      </div>

      {RANGED.includes(tab) && (
        <div className="no-print mb-6 flex flex-wrap items-center gap-3">
          <Pills
            value={rangeKey}
            onChange={setRangeKey}
            options={[
              { value: "month", label: t("period.month") },
              { value: "last_month", label: t("rep.lastMonth") },
              { value: "fy", label: fyNow },
              { value: "last_fy", label: fyLast },
              { value: "custom", label: t("period.custom") },
            ]}
          />
          {rangeKey === "custom" && (
            <div className="flex items-center gap-2">
              <Input
                type="date"
                className="h-9 w-40"
                value={custom.from}
                max={custom.to}
                onChange={(e) => e.target.value && setCustom((c) => ({ ...c, from: e.target.value }))}
                aria-label={t("common.from")}
              />
              <span className="text-muted">{t("rep.toWord")}</span>
              <Input
                type="date"
                className="h-9 w-40"
                value={custom.to}
                min={custom.from}
                onChange={(e) => e.target.value && setCustom((c) => ({ ...c, to: e.target.value }))}
                aria-label={t("common.to")}
              />
            </div>
          )}
          {(tab === "bs" || tab === "tb") && <span className="text-[14px] text-muted">{t("rep.asOfEnd")}</span>}
        </div>
      )}

      {tab === "overview" && <OverviewTab range={range} />}
      {tab === "events" && <EventsTab />}
      {tab === "categories" && <CategoriesTab range={range} />}
      {tab === "vendors" && <PartiesTab range={range} party="vendor" />}
      {tab === "clients" && <PartiesTab range={range} party="client" />}
      {tab === "receivable" && <OutstandingTab side="receivable" />}
      {tab === "payable" && <OutstandingTab side="payable" />}
      {tab === "cashflow" && <CashFlowTab range={range} />}
      {tab === "pl" && <ProfitLossTab range={range} />}
      {tab === "bs" && <BalanceSheetTab asOf={asOf} />}
      {tab === "tb" && <TrialBalanceTab asOf={asOf} />}
      {tab === "ledger" && <LedgerTab range={range} />}
    </div>
  );
}
