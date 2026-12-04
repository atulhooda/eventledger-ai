"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, PartyPopper, UserPlus, Wallet, Store } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmt, relDaysT, tEnum } from "@/i18n/dict";
import { cn, formatCompact, formatDate, formatINR, pct, todayISO } from "@/lib/format";
import { useLookups } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { useEntry } from "@/components/forms/EntryProvider";
import { Donut, Legend, MonthlyBars } from "@/components/charts";
import { Badge, Card, EmptyState, ErrorState, Input, Label, Money, PageHeader, Pills, ProgressBar, Select, Skeleton, Stat } from "@/components/ui";
import { TxnRow } from "@/components/transactions/TxnRow";

type Period = "today" | "week" | "month" | "fy" | "custom";

export default function DashboardPage() {
  const { t, orgId } = useSession();
  const entry = useEntry();
  const L = useLookups();
  const [period, setPeriod] = useState<Period>("month");
  const [from, setFrom] = useState(todayISO().slice(0, 8) + "01");
  const [to, setTo] = useState(todayISO());
  const [eventId, setEventId] = useState("");

  const q = useQuery({
    queryKey: ["dashboard", orgId, period, from, to, eventId],
    queryFn: () =>
      api.dashboard({
        period,
        date_from: period === "custom" ? from : undefined,
        date_to: period === "custom" ? to : undefined,
        event_id: eventId || undefined,
      }),
    placeholderData: (prev) => prev,
  });
  const d = q.data;

  const quick = [
    { label: t("action.addExpense"), icon: ArrowUpRight, run: () => entry.openTxn("expense") },
    { label: t("action.recordIncome"), icon: ArrowDownLeft, run: () => entry.openTxn("income") },
    { label: t("action.receivePayment"), icon: Wallet, run: () => entry.openTxn("payment_in") },
    { label: t("action.makePayment"), icon: Store, run: () => entry.openTxn("payment_out") },
    { label: t("action.createEvent"), icon: PartyPopper, run: () => entry.openEvent() },
    { label: t("action.addClient"), icon: UserPlus, run: () => entry.openParty("client") },
  ];

  return (
    <div>
      <PageHeader eyebrow={t("page.dashboard.eyebrow")} title={t("page.dashboard.title")} sub={t("page.dashboard.sub")} dot="pos" />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {quick.map(({ label, icon: Icon, run }) => (
          <button
            key={label}
            onClick={run}
            className="group flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3.5 text-left text-[14.5px] font-semibold shadow-card transition hover:border-brand hover:shadow-md"
          >
            <span className="flex size-9 items-center justify-center rounded-xl bg-brand-soft text-brand transition group-hover:bg-brand group-hover:text-white">
              <Icon className="size-[18px]" />
            </span>
            {label}
          </button>
        ))}
      </div>

      <div className="mb-8 flex flex-wrap items-center gap-3">
        <Pills
          value={period}
          onChange={setPeriod}
          options={(["today", "week", "month", "fy", "custom"] as Period[]).map((p) => ({ value: p, label: t(`period.${p}`) }))}
        />
        {period === "custom" && (
          <div className="flex items-center gap-2">
            <Input type="date" className="h-9 w-40" value={from} onChange={(e) => setFrom(e.target.value)} />
            <span className="text-muted">→</span>
            <Input type="date" className="h-9 w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </div>
        )}
        <Select className="h-9 w-56" value={eventId} onChange={(e) => setEventId(e.target.value)} aria-label={t("dash.filterByEvent")}>
          <option value="">{t("common.allEvents")}</option>
          {L.events.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </Select>
      </div>

      {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {!d && q.isLoading && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      )}

      {d && (
        <div className={cn("space-y-6 transition-opacity", q.isFetching && "opacity-70")}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label={t("money.revenue")} value={formatCompact(d.totals.revenue_paise)} sub={formatINR(d.totals.revenue_paise)} />
            <Stat label={t("money.expenses")} value={formatCompact(d.totals.expenses_paise)} sub={formatINR(d.totals.expenses_paise)} />
            <Stat
              label={`${t("money.profit")} · ${t("money.margin")} ${pct(d.totals.margin_bp)}`}
              value={formatCompact(d.totals.net_profit_paise)}
              tone={d.totals.net_profit_paise >= 0 ? "pos" : "neg"}
              sub={formatINR(d.totals.net_profit_paise)}
            />
            <Stat
              label={`${t("money.cash")} + ${t("money.bank")}`}
              value={formatCompact(d.totals.cash_balance_paise + d.totals.bank_balance_paise)}
              tone="brand"
              sub={fmt(t("dash.cashBankSub"), { cash: formatCompact(d.totals.cash_balance_paise), bank: formatCompact(d.totals.bank_balance_paise) })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Link href="/reports?tab=receivable">
              <Stat
                label={t("money.toReceive")}
                value={formatCompact(d.totals.to_receive_paise)}
                sub={fmt(t("dash.advancesHeld"), { amt: formatCompact(d.totals.client_advances_paise) })}
              />
            </Link>
            <Link href="/reports?tab=payable">
              <Stat
                label={t("money.toPay")}
                value={formatCompact(d.totals.to_pay_paise)}
                tone={d.totals.to_pay_paise > 0 ? "neg" : undefined}
                sub={fmt(t("dash.advancesGiven"), { amt: formatCompact(d.totals.vendor_advances_paise) })}
              />
            </Link>
            <Link href="/events">
              <Stat label={t("dash.activeEvents")} value={d.totals.active_events} sub={fmt(t("dash.pipelineSub"), { n: d.totals.pipeline_events })} />
            </Link>
            <Link href="/calendar">
              <Stat
                label={t("dash.upcomingEvents")}
                value={d.totals.upcoming_events}
                sub={d.upcoming_events[0] ? fmt(t("dash.next"), { name: d.upcoming_events[0].name }) : t("dash.noneScheduled")}
              />
            </Link>
          </div>

          <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Card className="p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <Label>{t("dash.inVsOut")}</Label>
                <div className="flex gap-4 text-[13px] text-muted">
                  <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-brand" />{t("money.in")}</span>
                  <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-[#B8BCC8]" />{t("money.out")}</span>
                </div>
              </div>
              <MonthlyBars
                data={d.monthly}
                a={{ key: "money_in_paise", label: t("money.in") }}
                b={{ key: "money_out_paise", label: t("money.out") }}
              />
            </Card>
            <Card className="p-6">
              <Label>{t("dash.whereMoneyWent")}</Label>
              {d.expense_by_category.length === 0 ? (
                <div className="mt-6 text-[15px] text-muted">{t("dash.noExpenses")}</div>
              ) : (
                <div className="mt-5 flex flex-col items-center gap-6 sm:flex-row xl:flex-col 2xl:flex-row">
                  <Donut
                    data={topN(d.expense_by_category, t("dash.others")).map((c) => ({ name: c.name, value: c.amount_paise }))}
                    centerValue={formatCompact(d.totals.expenses_paise)}
                    centerLabel={t("dash.spentCenter")}
                  />
                  <div className="w-full flex-1">
                    <Legend items={topN(d.expense_by_category, t("dash.others")).map((c) => ({ label: c.name, value: formatCompact(c.amount_paise), sub: pct(c.share_bp) }))} />
                  </div>
                </div>
              )}
            </Card>
          </div>

          <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Card className="p-6">
              <div className="mb-4 flex items-center justify-between">
                <Label>{t("dash.revVsExp")}</Label>
              </div>
              <MonthlyBars
                data={d.monthly}
                a={{ key: "income_paise", label: t("money.revenue"), color: "#2F8F46" }}
                b={{ key: "expenses_paise", label: t("money.expenses"), color: "#D08A1E" }}
                height={220}
              />
            </Card>
            <Card className="p-6">
              <Label>{t("dash.cashBank")}</Label>
              <ul className="mt-5 space-y-3">
                {d.money_accounts.map((a) => (
                  <li key={a.account_id} className="flex items-center justify-between text-[15px]">
                    <span className="text-ink-2">{a.name}</span>
                    <Money paise={a.balance_paise} tone={a.balance_paise < 0 ? "neg" : undefined} className="font-semibold" />
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between px-6 pt-6">
              <Label>{t("dash.eventProfit")}</Label>
              <Link href="/reports?tab=events" className="text-[14px] font-semibold text-brand">{t("dash.allEventsLink")}</Link>
            </div>
            {d.event_profitability.length === 0 ? (
              <div className="p-6"><EmptyState title={t("common.noEventsYet")} action={<button className="font-semibold text-brand" onClick={() => entry.openEvent()}>{t("dash.createFirstEvent")}</button>} /></div>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {d.event_profitability.map((e) => {
                  const f = e.financials!;
                  return (
                    <li key={e.id}>
                      <Link href={`/events/${e.id}`} className="grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-2 px-6 py-4 hover:bg-card-soft sm:grid-cols-[2fr_1fr_1fr_1fr]">
                        <div className="min-w-0">
                          <div className="truncate text-[15.5px] font-semibold">{e.name}</div>
                          <div className="text-[13.5px] text-muted">
                            {tEnum(t, "eventStatus", e.status)} {e.start_date && `· ${formatDate(e.start_date)}`} {e.client_name && `· ${e.client_name}`}
                          </div>
                        </div>
                        <div className="hidden text-right sm:block">
                          <div className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-muted">{t("money.revenue")}</div>
                          <Money paise={f.revenue_paise} compact className="text-[15px]" />
                        </div>
                        <div className="hidden text-right sm:block">
                          <div className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-muted">{t("common.spent")}</div>
                          <Money paise={f.expenses_paise} compact className="text-[15px]" />
                        </div>
                        <div className="text-right">
                          <div className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-muted">{t("money.profit")} · {pct(f.margin_bp)}</div>
                          <Money paise={f.profit_paise} compact tone="auto" className="text-[16px] font-bold" />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-6">
              <Label>{t("dash.upcomingEvents")}</Label>
              {d.upcoming_events.length === 0 ? (
                <div className="mt-5 text-[15px] text-muted">{t("dash.nothingScheduled")}</div>
              ) : (
                <ul className="mt-4 divide-y divide-line">
                  {d.upcoming_events.map((e) => (
                    <li key={e.id}>
                      <Link href={`/events/${e.id}`} className="flex items-center justify-between gap-3 py-3">
                        <div className="min-w-0">
                          <div className="truncate text-[15.5px] font-semibold">{e.name}</div>
                          <div className="text-[13.5px] text-muted">{e.venue || e.city || tEnum(t, "eventType", e.event_type)}</div>
                        </div>
                        <div className="text-right">
                          <div className="text-[15px] font-semibold">{formatDate(e.start_date)}</div>
                          <div className="font-mono text-[12px] text-muted">{e.start_date && relDaysT(t, e.start_date)}</div>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="p-6">
              <div className="flex items-center justify-between">
                <Label>{t("dash.paymentsDue")}</Label>
              </div>
              {d.deadlines.length === 0 ? (
                <div className="mt-5 text-[15px] text-muted">{t("dash.nothingDue")}</div>
              ) : (
                <ul className="mt-4 divide-y divide-line">
                  {d.deadlines.map((r) => (
                    <li key={r.txn_id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold">
                          {fmt(t(r.side === "receive" ? "dash.collectFrom" : "dash.payTo"), { name: r.party_name ?? "—" })}
                        </div>
                        <div className="truncate text-[13.5px] text-muted">
                          {[r.event_name, r.category_name, r.description].filter(Boolean).join(" · ")}
                        </div>
                      </div>
                      <div className="text-right">
                        <Money paise={r.outstanding_paise} className={cn("text-[15px] font-bold", r.side === "receive" ? "text-pos" : "text-ink")} />
                        <div className={cn("text-[12.5px]", r.days_overdue > 0 ? "text-neg" : "text-muted")}>
                          {r.days_overdue > 0 ? fmt(t("dash.daysOverdue"), { n: r.days_overdue }) : fmt(t("dash.dueWhen"), { when: relDaysT(t, r.due) })}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {d.budget_alerts.length > 0 && (
            <Card className="p-6">
              <Label dot="warn">{t("dash.budgetAlerts")}</Label>
              <ul className="mt-4 space-y-4">
                {d.budget_alerts.map((a) => (
                  <li key={a.event_id}>
                    <Link href={`/events/${a.event_id}`} className="block">
                      <div className="mb-1.5 flex items-center justify-between text-[15px]">
                        <span className="font-semibold">
                          {a.event_name} <Badge tone={a.level === "over" ? "neg" : "warn"}>{a.level === "over" ? t("common.overBudget") : t("common.nearBudget")}</Badge>
                        </span>
                        <span className="text-muted num">
                          {formatCompact(a.spent_paise)} / {formatCompact(a.budget_paise)} · {pct(a.used_bp)}
                        </span>
                      </div>
                      <ProgressBar bp={a.used_bp} alert={a.level} />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between px-6 pt-6">
              <Label>{t("dash.recent")}</Label>
              <Link href="/transactions" className="text-[14px] font-semibold text-brand">{t("dash.allTxns")}</Link>
            </div>
            {d.recent_transactions.length === 0 ? (
              <div className="p-6">
                <EmptyState title={t("common.noEntriesYet")} sub={t("dash.noEntriesSub")} />
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {d.recent_transactions.map((tx) => (
                  <TxnRow key={tx.id} t={tx} />
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

function topN<R extends { name: string; amount_paise: number; share_bp: number }>(rows: R[], othersLabel: string, n = 6) {
  if (rows.length <= n) return rows;
  const head = rows.slice(0, n - 1);
  const rest = rows.slice(n - 1);
  return [
    ...head,
    {
      ...rest[0],
      name: othersLabel,
      amount_paise: rest.reduce((a, r) => a + r.amount_paise, 0),
      share_bp: rest.reduce((a, r) => a + r.share_bp, 0),
    },
  ];
}
