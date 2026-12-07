"use client";

import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Download, Printer, XCircle } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { downloadCSV, rupees } from "@/lib/csv";
import { fmt, tEnum, type Key } from "@/i18n/dict";
import { cn, formatCompact, formatDate, formatINR, pct } from "@/lib/format";
import { clientHref, eventHref, vendorHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import type { AccountSum } from "@/lib/types";
import { Donut, Legend, MonthlyBars } from "@/components/charts";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Label,
  Money,
  ProgressBar,
  Segmented,
  Select,
  Skeleton,
  Stat,
  Table,
  Td,
  Th,
} from "@/components/ui";

export type Range = { from: string; to: string };
type Csv = { name: string; header: string[]; rows: (string | number | null | undefined)[][] };

/* ------------------------------------------------------------------ shared bits */

export function Toolbar({ title, csv, children }: { title: string; csv?: () => Csv | null; children?: ReactNode }) {
  const { t } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const wantDownload = params.get("download") === "1";
  const fired = useRef(false);

  // `?download=1` (e.g. from the assistant): download this report's CSV once its data is loaded,
  // then drop the flag from the URL. No deps on purpose: `csv` is a fresh closure every render and
  // only returns non-null once data has arrived; the ref makes it fire exactly once.
  useEffect(() => {
    if (!wantDownload || fired.current || !csv) return;
    const c = csv();
    if (!c) return;
    fired.current = true;
    downloadCSV(c.name, c.header, c.rows);
    const p = new URLSearchParams(params.toString());
    p.delete("download");
    router.replace(`${path}${p.toString() ? `?${p}` : ""}`, { scroll: false });
  });

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <Label dot="brand">{title}</Label>
      <div className="no-print flex flex-wrap items-center gap-2">
        {children}
        {csv && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const c = csv();
              if (c) downloadCSV(c.name, c.header, c.rows);
            }}
          >
            <Download className="size-4" /> {t("action.export")}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={() => window.print()}>
          <Printer className="size-4" /> {t("action.print")}
        </Button>
      </div>
    </div>
  );
}

function Loading() {
  return <Skeleton className="h-72" />;
}

function Check({ ok, okText, badText }: { ok: boolean; okText: string; badText: string }) {
  return ok ? (
    <Badge tone="pos">
      <CheckCircle2 className="size-3.5" /> {okText}
    </Badge>
  ) : (
    <Badge tone="neg">
      <XCircle className="size-3.5" /> {badText}
    </Badge>
  );
}

function ShareBar({ bp }: { bp: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
      <div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, bp / 100)}%` }} />
    </div>
  );
}

const tag = (r: Range) => `${r.from}_to_${r.to}`;

/* ------------------------------------------------------------------ Overview */

export function OverviewTab({ range }: { range: Range }) {
  const { orgId, t } = useSession();
  const pl = useQuery({
    queryKey: ["reports", orgId, "monthly", range],
    queryFn: () => api.monthly({ date_from: range.from, date_to: range.to }),
  });
  const cats = useQuery({
    queryKey: ["reports", orgId, "categories", "expense", range],
    queryFn: () => api.categoryReport({ kind: "expense", date_from: range.from, date_to: range.to }),
  });
  const vendors = useQuery({
    queryKey: ["reports", orgId, "parties", "vendor", range],
    queryFn: () => api.partyReport({ party: "vendor", date_from: range.from, date_to: range.to }),
  });
  const clients = useQuery({
    queryKey: ["reports", orgId, "parties", "client", range],
    queryFn: () => api.partyReport({ party: "client", date_from: range.from, date_to: range.to }),
  });
  if (pl.isError) return <ErrorState error={pl.error} onRetry={() => pl.refetch()} />;
  if (!pl.data) return <Loading />;
  const income = pl.data.reduce((a, m) => a + m.income_paise, 0);
  const expenses = pl.data.reduce((a, m) => a + m.expenses_paise, 0);
  const profit = income - expenses;
  const margin = income > 0 ? Math.trunc((profit * 10000) / income) : null;
  const topCats = (cats.data ?? []).slice(0, 6);

  return (
    <div className="space-y-6">
      <Toolbar
        title={t("rep.overview")}
        csv={() => ({
          name: `overview-${tag(range)}`,
          header: ["Month", "Income (₹)", "Expenses (₹)", "Profit (₹)", "Money in (₹)", "Money out (₹)"],
          rows: pl.data!.map((m) => [m.month, rupees(m.income_paise), rupees(m.expenses_paise), rupees(m.profit_paise), rupees(m.money_in_paise), rupees(m.money_out_paise)]),
        })}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label={t("money.revenue")} value={formatCompact(income)} sub={formatINR(income)} />
        <Stat label={t("money.expenses")} value={formatCompact(expenses)} sub={formatINR(expenses)} />
        <Stat
          label={`${t("money.profit")} · ${t("money.margin")} ${pct(margin)}`}
          value={formatCompact(profit)}
          tone={profit >= 0 ? "pos" : "neg"}
          sub={formatINR(profit)}
        />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card className="p-6">
          <Label className="mb-4">{t("dash.revVsExp")}</Label>
          <MonthlyBars
            data={pl.data}
            a={{ key: "income_paise", label: t("money.revenue"), color: "#2F8F46" }}
            b={{ key: "expenses_paise", label: t("money.expenses"), color: "#D08A1E" }}
          />
        </Card>
        <Card className="p-6">
          <Label>{t("dash.whereMoneyWent")}</Label>
          {topCats.length === 0 ? (
            <div className="mt-6 text-[15px] text-muted">{t("dash.noExpenses")}</div>
          ) : (
            <div className="mt-5 flex flex-col items-center gap-6">
              <Donut data={topCats.map((c) => ({ name: c.name, value: c.amount_paise }))} centerValue={formatCompact(expenses)} centerLabel={t("dash.spentCenter")} />
              <div className="w-full">
                <Legend items={topCats.map((c) => ({ label: c.name, value: formatCompact(c.amount_paise), sub: pct(c.share_bp) }))} />
              </div>
            </div>
          )}
        </Card>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <TopList title={t("rep.topVendors")} rows={vendors.data} href={vendorHref} />
        <TopList title={t("rep.topClients")} rows={clients.data} href={clientHref} />
      </div>
    </div>
  );
}

function TopList({ title, rows, href }: { title: string; rows?: { party_id: string; name: string; amount_paise: number; event_count: number }[]; href: (id: string) => string }) {
  const { t } = useSession();
  const top = (rows ?? []).slice(0, 6);
  const max = top[0]?.amount_paise ?? 0;
  return (
    <Card className="p-6">
      <Label>{title}</Label>
      {!rows ? (
        <Skeleton className="mt-4 h-40" />
      ) : top.length === 0 ? (
        <div className="mt-5 text-[15px] text-muted">{t("common.nothingInPeriod")}</div>
      ) : (
        <ul className="mt-4 space-y-4">
          {top.map((r) => (
            <li key={r.party_id}>
              <div className="mb-1.5 flex items-center justify-between text-[15px]">
                <Link href={href(r.party_id)} className="font-semibold hover:text-brand">
                  {r.name}
                </Link>
                <Money paise={r.amount_paise} compact className="font-semibold" />
              </div>
              <ShareBar bp={max ? Math.trunc((r.amount_paise * 10000) / max) : 0} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ Events */

export function EventsTab() {
  const { orgId, t } = useSession();
  const [pipeline, setPipeline] = useState<"no" | "yes">("no");
  const q = useQuery({
    queryKey: ["reports", orgId, "events", pipeline],
    queryFn: () => api.eventReport({ include_pipeline: pipeline === "yes" }),
  });
  return (
    <div>
      <Toolbar
        title={t("rep.eventProfit")}
        csv={() =>
          q.data
            ? {
                name: "event-profitability",
                header: ["Event", "Status", "Date", "Client", "Contract (₹)", "Revenue (₹)", "Spent (₹)", "Profit (₹)", "Margin %", "Budget (₹)", "Budget used %", "Cash received (₹)", "Remaining from client (₹)"],
                rows: q.data.map((e) => {
                  const f = e.financials!;
                  return [e.name, e.status, e.start_date, e.client_name, rupees(f.contract_value_paise), rupees(f.revenue_paise), rupees(f.expenses_paise), rupees(f.profit_paise), f.margin_bp != null ? (f.margin_bp / 100).toFixed(1) : "", rupees(f.budget_paise), f.budget_used_bp != null ? (f.budget_used_bp / 100).toFixed(1) : "", rupees(f.cash_received_paise), rupees(f.remaining_from_client_paise)];
                }),
              }
            : null
        }
      >
        <Segmented
          value={pipeline}
          onChange={setPipeline}
          options={[
            { value: "no", label: t("rep.confirmedDone") },
            { value: "yes", label: t("rep.includeEnquiries") },
          ]}
        />
      </Toolbar>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <EmptyState title={t("common.noEventsYet")} />
      ) : (
        <Table
          head={
            <>
              <Th>{t("common.event")}</Th>
              <Th right>{t("money.revenue")}</Th>
              <Th right>{t("common.spent")}</Th>
              <Th right>{t("money.profit")}</Th>
              <Th className="min-w-40">{t("rep.budgetUsed")}</Th>
              <Th right>{t("common.received")}</Th>
              <Th right>{t("rep.stillToCollect")}</Th>
            </>
          }
        >
          {q.data.map((e) => {
            const f = e.financials!;
            return (
              <tr key={e.id} className="hover:bg-card-soft">
                <Td>
                  <Link href={eventHref(e.id)} className="font-semibold hover:text-brand">
                    {e.name}
                  </Link>
                  <div className="text-[13px] text-muted">
                    {tEnum(t, "eventStatus", e.status)} {e.start_date && `· ${formatDate(e.start_date, { year: true })}`}
                    {e.client_name && ` · ${e.client_name}`}
                  </div>
                </Td>
                <Td right>
                  <Money paise={f.revenue_paise} compact />
                </Td>
                <Td right>
                  <Money paise={f.expenses_paise} compact />
                </Td>
                <Td right>
                  <Money paise={f.profit_paise} compact tone="auto" className="font-bold" />
                  <div className="text-[12.5px] text-muted">{pct(f.margin_bp)}</div>
                </Td>
                <Td>
                  {f.budget_paise > 0 ? (
                    <>
                      <ProgressBar bp={f.budget_used_bp} alert={f.budget_alert} />
                      <div className={cn("mt-1 text-[12.5px]", f.budget_alert === "over" ? "text-neg" : f.budget_alert === "warning" ? "text-warn" : "text-muted")}>
                        {fmt(t("rep.pctOf"), { pct: pct(f.budget_used_bp), amt: formatCompact(f.budget_paise) })}
                      </div>
                    </>
                  ) : (
                    <span className="text-[13px] text-muted">{t("common.noBudget")}</span>
                  )}
                </Td>
                <Td right>
                  <Money paise={f.cash_received_paise} compact />
                </Td>
                <Td right>
                  <Money paise={f.remaining_from_client_paise} compact tone={f.remaining_from_client_paise > 0 ? undefined : "muted"} />
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Categories */

export function CategoriesTab({ range }: { range: Range }) {
  const { orgId, t } = useSession();
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const q = useQuery({
    queryKey: ["reports", orgId, "categories", kind, range],
    queryFn: () => api.categoryReport({ kind, date_from: range.from, date_to: range.to }),
  });
  const total = (q.data ?? []).reduce((a, r) => a + r.amount_paise, 0);
  return (
    <div>
      <Toolbar
        title={kind === "expense" ? t("rep.spendByCat") : t("rep.incomeByCat")}
        csv={() =>
          q.data ? { name: `categories-${kind}-${tag(range)}`, header: ["Category", "Amount (₹)", "Share %"], rows: q.data.map((r) => [r.name, rupees(r.amount_paise), (r.share_bp / 100).toFixed(1)]) } : null
        }
      >
        <Segmented value={kind} onChange={setKind} options={[
            { value: "expense", label: t("money.expenses") },
            { value: "income", label: t("rep.income") },
          ]} />
      </Toolbar>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <EmptyState title={t("common.nothingInPeriod")} />
      ) : (
        <Table
          head={
            <>
              <Th>{t("common.category")}</Th>
              <Th className="w-1/3">{t("common.share")}</Th>
              <Th right>{t("common.amount")}</Th>
            </>
          }
        >
          {q.data.map((r) => (
            <tr key={r.category_id}>
              <Td className="font-semibold">{r.name}</Td>
              <Td>
                <div className="flex items-center gap-3">
                  <ShareBar bp={r.share_bp} />
                  <span className="w-12 text-right text-[13px] text-muted num">{pct(r.share_bp)}</span>
                </div>
              </Td>
              <Td right>
                <Money paise={r.amount_paise} className="font-semibold" />
              </Td>
            </tr>
          ))}
          <tr className="bg-card-soft font-bold">
            <Td>{t("common.total")}</Td>
            <Td />
            <Td right>
              <Money paise={total} />
            </Td>
          </tr>
        </Table>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Vendors / clients */

export function PartiesTab({ range, party }: { range: Range; party: "vendor" | "client" }) {
  const { orgId, t } = useSession();
  const q = useQuery({
    queryKey: ["reports", orgId, "parties", party, range],
    queryFn: () => api.partyReport({ party, date_from: range.from, date_to: range.to }),
  });
  const total = (q.data ?? []).reduce((a, r) => a + r.amount_paise, 0);
  const partyHref = party === "vendor" ? vendorHref : clientHref;
  return (
    <div>
      <Toolbar
        title={party === "vendor" ? t("rep.spendByVendor") : t("rep.revenueByClient")}
        csv={() =>
          q.data
            ? { name: `${party}s-${tag(range)}`, header: [party === "vendor" ? "Vendor" : "Client", "Events", "Amount (₹)"], rows: q.data.map((r) => [r.name, r.event_count, rupees(r.amount_paise)]) }
            : null
        }
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : q.data.length === 0 ? (
        <EmptyState title={t("common.nothingInPeriod")} />
      ) : (
        <Table
          head={
            <>
              <Th>{party === "vendor" ? t("common.vendor") : t("common.client")}</Th>
              <Th right>{t("common.events")}</Th>
              <Th className="w-1/3">{t("common.share")}</Th>
              <Th right>{party === "vendor" ? t("common.spent") : t("money.revenue")}</Th>
            </>
          }
        >
          {q.data.map((r) => {
            const bp = total ? Math.trunc((r.amount_paise * 10000) / total) : 0;
            return (
              <tr key={r.party_id}>
                <Td>
                  <Link href={partyHref(r.party_id)} className="font-semibold hover:text-brand">
                    {r.name}
                  </Link>
                </Td>
                <Td right className="num">
                  {r.event_count}
                </Td>
                <Td>
                  <div className="flex items-center gap-3">
                    <ShareBar bp={bp} />
                    <span className="w-12 text-right text-[13px] text-muted num">{pct(bp)}</span>
                  </div>
                </Td>
                <Td right>
                  <Money paise={r.amount_paise} className="font-semibold" />
                </Td>
              </tr>
            );
          })}
          <tr className="bg-card-soft font-bold">
            <Td>{t("common.total")}</Td>
            <Td />
            <Td />
            <Td right>
              <Money paise={total} />
            </Td>
          </tr>
        </Table>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Outstanding */

const AGE: { key: string; label: Key }[] = [
  { key: "current", label: "rep.age.current" },
  { key: "1_30", label: "rep.age.1_30" },
  { key: "31_60", label: "rep.age.31_60" },
  { key: "61_90", label: "rep.age.61_90" },
  { key: "90_plus", label: "rep.age.90_plus" },
];

export function OutstandingTab({ side }: { side: "receivable" | "payable" }) {
  const { orgId, t } = useSession();
  const q = useQuery({ queryKey: ["reports", orgId, "outstanding", side], queryFn: () => api.outstanding(side) });
  const recv = side === "receivable";
  const partyHref = recv ? clientHref : vendorHref;
  return (
    <div className="space-y-6">
      <Toolbar
        title={recv ? t("money.toReceive") : t("money.toPay")}
        csv={() =>
          q.data
            ? {
                name: recv ? "money-to-receive" : "money-to-pay",
                header: [recv ? "Client" : "Vendor", "Event", "Category", "Description", "Bill date", "Due date", "Bill amount (₹)", "Outstanding (₹)", "Days overdue"],
                rows: q.data.rows.map((r) => [r.party_name, r.event_name, r.category_name, r.description, r.date, r.due_date, rupees(r.amount_paise), rupees(r.outstanding_paise), r.days_overdue]),
              }
            : null
        }
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3 xl:grid-cols-6">
            <Stat label={recv ? t("rep.totalToReceive") : t("rep.totalToPay")} value={formatCompact(q.data.total_paise)} tone={recv ? "pos" : q.data.total_paise ? "neg" : undefined} sub={formatINR(q.data.total_paise)} />
            {AGE.map((a) => (
              <Stat key={a.key} label={t(a.label)} value={formatCompact(q.data.ageing[a.key] ?? 0)} tone={a.key !== "current" && (q.data.ageing[a.key] ?? 0) > 0 ? "neg" : undefined} />
            ))}
          </div>
          {q.data.rows.length === 0 ? (
            <EmptyState title={recv ? t("rep.noOneOwes") : t("rep.youOweNone")} />
          ) : (
            <Table
              head={
                <>
                  <Th>{recv ? t("common.client") : t("common.vendor")}</Th>
                  <Th>{t("rep.for")}</Th>
                  <Th>{t("rep.due")}</Th>
                  <Th right>{t("rep.bill")}</Th>
                  <Th right>{t("rep.outstanding")}</Th>
                </>
              }
            >
              {q.data.rows.map((r) => (
                <tr key={r.txn_id} className="hover:bg-card-soft">
                  <Td>
                    {r.party_id ? (
                      <Link href={partyHref(r.party_id)} className="font-semibold hover:text-brand">
                        {r.party_name}
                      </Link>
                    ) : (
                      <span className="font-semibold">—</span>
                    )}
                  </Td>
                  <Td>
                    <Link href={`/transactions?open=${r.txn_id}`} className="hover:text-brand">
                      {[r.event_name, r.category_name, r.description].filter(Boolean).join(" · ") || t("rep.bill")}
                    </Link>
                    <div className="text-[13px] text-muted">{fmt(t("rep.billed"), { date: formatDate(r.date, { year: true }) })}</div>
                  </Td>
                  <Td>
                    <div>{formatDate(r.due_date ?? r.date, { year: true })}</div>
                    {r.days_overdue > 0 ? <div className="text-[13px] font-semibold text-neg">{fmt(t("rep.daysOverdue"), { n: r.days_overdue })}</div> : <div className="text-[13px] text-muted">{t("rep.age.current")}</div>}
                  </Td>
                  <Td right>
                    <Money paise={r.amount_paise} tone="muted" />
                  </Td>
                  <Td right>
                    <Money paise={r.outstanding_paise} className="font-bold" />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          <Card className="p-6">
            <Label>{recv ? t("rep.advHolding") : t("rep.advGiven")}</Label>
            <p className="mt-1 text-[14px] text-muted">
              {recv ? t("rep.advHoldingSub") : t("rep.advGivenSub")}
            </p>
            {q.data.advances.length === 0 ? (
              <div className="mt-4 text-[15px] text-muted">{t("common.none")}</div>
            ) : (
              <ul className="mt-4 divide-y divide-line">
                {q.data.advances.map((a) => (
                  <li key={a.party_id} className="flex items-center justify-between py-2.5 text-[15px]">
                    <Link href={partyHref(a.party_id)} className="font-medium hover:text-brand">
                      {a.name}
                    </Link>
                    <Money paise={a.amount_paise} className="font-semibold" />
                  </li>
                ))}
                <li className="flex items-center justify-between py-2.5 text-[15px] font-bold">
                  <span>{t("common.total")}</span>
                  <Money paise={q.data.total_advances_paise} />
                </li>
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Cash flow */

export function CashFlowTab({ range }: { range: Range }) {
  const { orgId, t } = useSession();
  const q = useQuery({
    queryKey: ["reports", orgId, "cash-flow", range],
    queryFn: () => api.cashFlow({ date_from: range.from, date_to: range.to }),
  });
  return (
    <div>
      <Toolbar
        title={t("rep.cashFlow")}
        csv={() =>
          q.data
            ? {
                name: `cash-flow-${tag(range)}`,
                header: ["Section", "Item", "Amount (₹)"],
                rows: [
                  ["Opening", "Cash + bank at start", rupees(q.data.opening_paise)],
                  ...q.data.inflows.map((r) => ["Money in", r.label, rupees(r.amount_paise)]),
                  ...q.data.outflows.map((r) => ["Money out", r.label, rupees(-r.amount_paise)]),
                  ["Closing", "Cash + bank at end", rupees(q.data.closing_paise)],
                ],
              }
            : null
        }
      >
        {q.data && <Check ok={q.data.reconciles} okText={t("rep.ties")} badText={t("rep.notTie")} />}
      </Toolbar>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label={t("rep.start")} value={formatCompact(q.data.opening_paise)} sub={formatINR(q.data.opening_paise)} />
            <Stat label={t("money.in")} value={formatCompact(q.data.total_in_paise)} tone="pos" sub={formatINR(q.data.total_in_paise)} />
            <Stat label={t("money.out")} value={formatCompact(q.data.total_out_paise)} sub={formatINR(q.data.total_out_paise)} />
            <Stat
              label={t("rep.end")}
              value={formatCompact(q.data.closing_paise)}
              tone="brand"
              sub={fmt(t("rep.net"), { amt: formatINR(q.data.net_paise, { sign: true }) })}
            />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <FlowList title={t("money.in")} rows={q.data.inflows} total={q.data.total_in_paise} tone="pos" />
            <FlowList title={t("money.out")} rows={q.data.outflows} total={q.data.total_out_paise} />
          </div>
        </div>
      )}
    </div>
  );
}

function FlowList({ title, rows, total, tone }: { title: string; rows: { label: string; amount_paise: number }[]; total: number; tone?: "pos" }) {
  const { t } = useSession();
  return (
    <Card className="p-6">
      <Label>{title}</Label>
      {rows.length === 0 ? (
        <div className="mt-4 text-[15px] text-muted">{t("common.none")}</div>
      ) : (
        <ul className="mt-4 divide-y divide-line">
          {rows.map((r) => (
            <li key={r.label} className="flex items-center justify-between gap-4 py-2.5 text-[15px]">
              <span className="text-ink-2">{r.label}</span>
              <Money paise={r.amount_paise} tone={tone} className="font-semibold" />
            </li>
          ))}
          <li className="flex items-center justify-between py-2.5 text-[15px] font-bold">
            <span>{t("common.total")}</span>
            <Money paise={total} tone={tone} />
          </li>
        </ul>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ Advanced: P&L */

function AccountRows({ rows }: { rows: AccountSum[] }) {
  return (
    <>
      {rows.map((r) => (
        <tr key={r.account_id}>
          <Td>
            <span className="text-muted num">{r.code}</span> {r.name}
          </Td>
          <Td right>
            <Money paise={r.balance_paise} />
          </Td>
        </tr>
      ))}
    </>
  );
}

function TotalRow({ label, paise, strong }: { label: string; paise: number; strong?: boolean }) {
  return (
    <tr className={cn("bg-card-soft", strong ? "font-extrabold" : "font-bold")}>
      <Td>{label}</Td>
      <Td right>
        <Money paise={paise} tone={strong ? "auto" : undefined} />
      </Td>
    </tr>
  );
}

export function ProfitLossTab({ range }: { range: Range }) {
  const { orgId, t } = useSession();
  const q = useQuery({
    queryKey: ["reports", orgId, "profit-loss", range],
    queryFn: () => api.profitLoss({ date_from: range.from, date_to: range.to }),
  });
  return (
    <div>
      <Toolbar
        title={fmt(t("rep.pl"), { from: formatDate(range.from, { year: true }), to: formatDate(range.to, { year: true }) })}
        csv={() =>
          q.data
            ? {
                name: `profit-loss-${tag(range)}`,
                header: ["Section", "Code", "Account", "Amount (₹)"],
                rows: [
                  ...q.data.income.map((r) => ["Income", r.code, r.name, rupees(r.balance_paise)]),
                  ["Income", "", "Total income", rupees(q.data.total_income_paise)],
                  ...q.data.expenses.map((r) => ["Expenses", r.code, r.name, rupees(r.balance_paise)]),
                  ["Expenses", "", "Total expenses", rupees(q.data.total_expenses_paise)],
                  ["", "", "Net profit", rupees(q.data.net_profit_paise)],
                ],
              }
            : null
        }
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <Table
          head={
            <>
              <Th>{t("rep.account")}</Th>
              <Th right>{t("common.amount")}</Th>
            </>
          }
        >
          <tr>
            <Td className="font-mono text-[11.5px] uppercase tracking-[0.2em] text-muted">{t("rep.income")}</Td>
            <Td />
          </tr>
          <AccountRows rows={q.data.income} />
          <TotalRow label={t("rep.totalIncome")} paise={q.data.total_income_paise} />
          <tr>
            <Td className="font-mono text-[11.5px] uppercase tracking-[0.2em] text-muted">{t("money.expenses")}</Td>
            <Td />
          </tr>
          <AccountRows rows={q.data.expenses} />
          <TotalRow label={t("rep.totalExpenses")} paise={q.data.total_expenses_paise} />
          <TotalRow label={fmt(t("rep.netProfit"), { pct: pct(q.data.margin_bp) })} paise={q.data.net_profit_paise} strong />
        </Table>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Advanced: balance sheet */

export function BalanceSheetTab({ asOf }: { asOf: string }) {
  const { orgId, t } = useSession();
  const q = useQuery({ queryKey: ["reports", orgId, "balance-sheet", asOf], queryFn: () => api.balanceSheet({ as_of: asOf }) });
  return (
    <div>
      <Toolbar
        title={fmt(t("rep.bs"), { date: formatDate(asOf, { year: true }) })}
        csv={() =>
          q.data
            ? {
                name: `balance-sheet-${asOf}`,
                header: ["Section", "Code", "Account", "Amount (₹)"],
                rows: [
                  ...q.data.assets.map((r) => ["Assets", r.code, r.name, rupees(r.balance_paise)]),
                  ["Assets", "", "Total assets", rupees(q.data.total_assets_paise)],
                  ...q.data.liabilities.map((r) => ["Liabilities", r.code, r.name, rupees(r.balance_paise)]),
                  ["Liabilities", "", "Total liabilities", rupees(q.data.total_liabilities_paise)],
                  ...q.data.equity.map((r) => ["Equity", r.code, r.name, rupees(r.balance_paise)]),
                  ["Equity", "", "Profit to date (not yet closed)", rupees(q.data.current_profit_paise)],
                  ["Equity", "", "Total equity", rupees(q.data.total_equity_paise)],
                ],
              }
            : null
        }
      >
        {q.data && <Check ok={q.data.balanced} okText={t("rep.balanced")} badText={t("rep.notBalanced")} />}
      </Toolbar>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Table
            head={
              <>
                <Th>{t("rep.assets")}</Th>
                <Th right>{t("common.amount")}</Th>
              </>
            }
          >
            <AccountRows rows={q.data.assets} />
            <TotalRow label={t("rep.totalAssets")} paise={q.data.total_assets_paise} />
          </Table>
          <Table
            head={
              <>
                <Th>{t("rep.liabEquity")}</Th>
                <Th right>{t("common.amount")}</Th>
              </>
            }
          >
            <AccountRows rows={q.data.liabilities} />
            <TotalRow label={t("rep.totalLiab")} paise={q.data.total_liabilities_paise} />
            <AccountRows rows={q.data.equity} />
            <tr>
              <Td>{t("rep.profitToDate")}</Td>
              <Td right>
                <Money paise={q.data.current_profit_paise} tone="auto" />
              </Td>
            </tr>
            <TotalRow label={t("rep.totalEquity")} paise={q.data.total_equity_paise} />
            <TotalRow label={t("rep.liabPlusEquity")} paise={q.data.total_liabilities_paise + q.data.total_equity_paise} />
          </Table>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Advanced: trial balance */

export function TrialBalanceTab({ asOf }: { asOf: string }) {
  const { orgId, t } = useSession();
  const q = useQuery({ queryKey: ["reports", orgId, "trial-balance", asOf], queryFn: () => api.trialBalance({ as_of: asOf }) });
  return (
    <div>
      <Toolbar
        title={fmt(t("rep.tb"), { date: formatDate(asOf, { year: true }) })}
        csv={() =>
          q.data
            ? {
                name: `trial-balance-${asOf}`,
                header: ["Code", "Account", "Type", "Debit (₹)", "Credit (₹)"],
                rows: [
                  ...q.data.rows.map((r) => [r.code, r.name, r.type, rupees(r.closing_debit_paise), rupees(r.closing_credit_paise)]),
                  ["", "Total", "", rupees(q.data.total_debit_paise), rupees(q.data.total_credit_paise)],
                ],
              }
            : null
        }
      >
        {q.data && <Check ok={q.data.balanced} okText={t("rep.drEqCr")} badText={t("rep.drNeCr")} />}
      </Toolbar>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : q.data.rows.length === 0 ? (
        <EmptyState title={t("common.noEntriesYet")} />
      ) : (
        <Table
          head={
            <>
              <Th>{t("rep.account")}</Th>
              <Th>{t("common.type")}</Th>
              <Th right>{t("rep.debit")}</Th>
              <Th right>{t("rep.credit")}</Th>
            </>
          }
        >
          {q.data.rows.map((r) => (
            <tr key={r.account_id}>
              <Td>
                <span className="text-muted num">{r.code}</span> {r.name}
              </Td>
              <Td className="text-muted">{tEnum(t, "acctType", r.type)}</Td>
              <Td right>{r.closing_debit_paise ? <Money paise={r.closing_debit_paise} /> : ""}</Td>
              <Td right>{r.closing_credit_paise ? <Money paise={r.closing_credit_paise} /> : ""}</Td>
            </tr>
          ))}
          <tr className="bg-card-soft font-bold">
            <Td>{t("common.total")}</Td>
            <Td />
            <Td right>
              <Money paise={q.data.total_debit_paise} />
            </Td>
            <Td right>
              <Money paise={q.data.total_credit_paise} />
            </Td>
          </tr>
        </Table>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Advanced: ledger */

export function LedgerTab({ range }: { range: Range }) {
  const { orgId, t } = useSession();
  const accounts = useQuery({ queryKey: ["accounts", orgId, "all"], queryFn: () => api.accounts() });
  const [picked, setPicked] = useState("");
  const accountId = picked || accounts.data?.find((a) => a.system_key === "bank")?.id || accounts.data?.[0]?.id || "";
  const q = useQuery({
    queryKey: ["reports", orgId, "ledger", accountId, range],
    queryFn: () => api.accountLedger(accountId, { date_from: range.from, date_to: range.to }),
    enabled: !!accountId,
  });
  return (
    <div>
      <Toolbar
        title={t("rep.ledger")}
        csv={() =>
          q.data
            ? {
                name: `ledger-${q.data.account.code}-${tag(range)}`,
                header: ["Date", "Narration", "Voucher", "Debit (₹)", "Credit (₹)", "Balance (₹)"],
                rows: [
                  [range.from, "Opening balance", "", "", "", rupees(q.data.opening_paise)],
                  ...q.data.rows.map((r) => [r.date, r.narration, r.voucher_type, rupees(r.debit_paise), rupees(r.credit_paise), rupees(r.balance_paise)]),
                  [range.to, "Closing balance", "", "", "", rupees(q.data.closing_paise)],
                ],
              }
            : null
        }
      >
        <Select className="h-9 w-72" value={accountId} onChange={(e) => setPicked(e.target.value)} aria-label={t("rep.account")}>
          {(accounts.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </Select>
      </Toolbar>
      {accounts.isError ? (
        <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <Table
          head={
            <>
              <Th>{t("common.date")}</Th>
              <Th>{t("rep.narration")}</Th>
              <Th right>{t("rep.debit")}</Th>
              <Th right>{t("rep.credit")}</Th>
              <Th right>{t("common.balance")}</Th>
            </>
          }
        >
          <tr className="bg-card-soft">
            <Td>{formatDate(range.from)}</Td>
            <Td className="font-semibold">{t("rep.opening")}</Td>
            <Td />
            <Td />
            <Td right>
              <Money paise={q.data.opening_paise} className="font-semibold" />
            </Td>
          </tr>
          {q.data.rows.map((r, i) => (
            <tr key={`${r.entry_id}-${i}`} className={r.is_reversal ? "opacity-60" : undefined}>
              <Td className="whitespace-nowrap">{formatDate(r.date)}</Td>
              <Td>
                {r.source_txn_id ? (
                  <Link href={`/transactions?open=${r.source_txn_id}`} className="hover:text-brand">
                    {r.narration}
                  </Link>
                ) : (
                  r.narration
                )}
                <div className="text-[12.5px] text-muted">
                  {fmt(t("rep.voucher"), { type: tEnum(t, "voucher", r.voucher_type) })} {r.is_reversal && t("rep.reversal")}
                </div>
              </Td>
              <Td right>{r.debit_paise ? <Money paise={r.debit_paise} /> : ""}</Td>
              <Td right>{r.credit_paise ? <Money paise={r.credit_paise} /> : ""}</Td>
              <Td right>
                <Money paise={r.balance_paise} tone={r.balance_paise < 0 ? "neg" : undefined} />
              </Td>
            </tr>
          ))}
          <tr className="bg-card-soft font-bold">
            <Td>{formatDate(range.to)}</Td>
            <Td>{t("rep.closing")}</Td>
            <Td />
            <Td />
            <Td right>
              <Money paise={q.data.closing_paise} />
            </Td>
          </tr>
        </Table>
      )}
    </div>
  );
}
