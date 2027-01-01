"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, BookCheck, ClipboardList, FileText, Pencil, Trash2, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api } from "@/lib/api";
import { clientHref, closingHref, recordIdParam } from "@/lib/routes";
import { fmt, tEnum } from "@/i18n/dict";
import { formatCompact, formatDate, formatINR, pct } from "@/lib/format";
import { useCan, useSession } from "@/lib/session";
import { EVENT_STATUSES, type EventStatus } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  Label,
  Money,
  ProgressBar,
  Select,
  Skeleton,
  useToast,
} from "@/components/ui";
import { TxnRow } from "@/components/transactions/TxnRow";
import { BudgetSection } from "@/components/events/BudgetEditor";
import { TaskList } from "@/components/events/TaskList";
import { DocTable } from "@/components/documents/DocList";
import { StatusBadge, statusLabel } from "@/components/events/status";

export default function EventWorkspacePage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <EventFromQuery />
    </Suspense>
  );
}

/** The event id comes from ?id= because the app is a static export (see lib/routes.ts). */
function EventFromQuery() {
  // Only a record id (a UUID) ever reaches the API; anything else is "could not load".
  const id = recordIdParam(useSearchParams(), "id");
  return id ? <EventWorkspace key={id} id={id} /> : <ErrorState error={null} />;
}

function EventWorkspace({ id }: { id: string }) {
  const { orgId, t } = useSession();
  const can = useCan();
  const entry = useEntry();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const q = useQuery({ queryKey: ["event", orgId, id], queryFn: () => api.event(id) });
  const docs = useQuery({
    queryKey: ["documents", orgId, "event", id],
    queryFn: () => api.documents({ event_id: id }),
  });
  const txns = useQuery({
    queryKey: ["transactions", orgId, { event_id: id }],
    queryFn: () => api.transactions({ event_id: id, limit: 100 }),
  });

  const setStatus = useMutation({
    mutationFn: (status: EventStatus) => api.patchEvent(id, { status }),
    onSuccess: async (ev) => {
      await Promise.all(["event", "events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast(fmt(t("event.statusToast"), { status: statusLabel(t, ev.status) }));
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("event.couldNotChangeStatus"), "neg"),
  });

  const del = useMutation({
    mutationFn: () => api.deleteEvent(id),
    onSuccess: async () => {
      await Promise.all(["events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast(t("event.deleted"));
      router.push("/events");
    },
    onError: (e) => {
      setConfirmDelete(false);
      toast(e instanceof Error ? e.message : t("common.couldNotDelete"), "neg");
    },
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data)
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-2/3" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
        <Skeleton className="h-72" />
      </div>
    );

  const ev = q.data;
  const f = ev.financials!;
  const preset = { event_id: ev.id, client_id: ev.client_id ?? undefined };
  const docQs = new URLSearchParams({ event_id: ev.id, ...(ev.client_id ? { client_id: ev.client_id } : {}) }).toString();

  return (
    <div>
      <Link href="/events" className="mb-5 inline-flex items-center gap-1.5 text-[14px] font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t("common.allEvents")}
      </Link>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Label dot="brand">
            {tEnum(t, "eventType", ev.event_type)} {ev.start_date && `· ${formatDate(ev.start_date, { year: true })}`}
          </Label>
          <h1 className="mt-3 text-[36px] font-extrabold leading-[1.05] tracking-[-0.035em] sm:text-[48px]">
            {ev.name}
            <span className="text-brand">.</span>
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[15px] text-muted">
            <StatusBadge status={ev.status} />
            {ev.client_id && ev.client_name ? (
              <Link href={clientHref(ev.client_id)} className="font-medium text-brand">
                {ev.client_name}
              </Link>
            ) : (
              <span>{t("event.noClient")}</span>
            )}
            {(ev.venue || ev.city) && <span>· {[ev.venue, ev.city && !ev.venue?.toLowerCase().includes(ev.city.toLowerCase()) ? ev.city : null].filter(Boolean).join(", ")}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 no-print">
          {can.manageEvents && (
            <>
              <Select
                className="h-10 w-44"
                value={ev.status}
                disabled={setStatus.isPending}
                onChange={(e) => setStatus.mutate(e.target.value as EventStatus)}
                aria-label={t("event.statusAria")}
              >
                {EVENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(t, s)}
                  </option>
                ))}
              </Select>
              <Button variant="secondary" onClick={() => entry.editEvent(ev)}>
                <Pencil className="size-4" /> {t("action.edit")}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} aria-label={t("event.deleteAria")}>
                <Trash2 className="size-4" />
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="mb-6 flex flex-wrap gap-2 no-print">
        <Button variant="secondary" onClick={() => entry.openTxn("expense", { event_id: ev.id })}>
          <ArrowUpRight className="size-4" /> {t("action.addExpense")}
        </Button>
        <Button variant="secondary" onClick={() => entry.openTxn("payment_in", preset)}>
          <Wallet className="size-4" /> {t("action.receivePayment")}
        </Button>
        <Button variant="secondary" onClick={() => entry.openTxn("income", preset)}>
          <ArrowDownLeft className="size-4" /> {t("action.recordIncome")}
        </Button>
        <Button variant="secondary" onClick={() => entry.openTxn("payment_out", { event_id: ev.id })}>
          <ArrowUpRight className="size-4" /> {t("action.makePayment")}
        </Button>
        {can.writeTxn && (
          <>
            <Button variant="secondary" onClick={() => router.push(`/quotations/new?${docQs}`)}>
              <FileText className="size-4" /> {t("doc.newQuotation")}
            </Button>
            <Button variant="secondary" onClick={() => router.push(`/work-orders/new?${docQs}`)}>
              <ClipboardList className="size-4" /> {t("doc.newWorkOrder")}
            </Button>
            <Button variant="secondary" onClick={() => router.push(closingHref(ev.id))}>
              <BookCheck className="size-4" /> {t("close.open")}
            </Button>
          </>
        )}
      </div>

      {/* Profit picture (from the books) */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <BigStat label={t("event.contractValue")} value={ev.contract_value_paise} sub={fmt(t("event.expectedProfitSub"), { amt: formatCompact(f.expected_profit_paise) })} />
        <BigStat label={t("event.revenueBilled")} value={f.revenue_paise} sub={t("event.revenueBilledSub")} />
        <BigStat
          label={t("common.spent")}
          value={f.expenses_paise}
          sub={
            f.budget_paise > 0 ? (
              <span className="flex items-center gap-2">
                {fmt(t("event.spentOfBudget"), { budget: formatCompact(f.budget_paise), pct: pct(f.budget_used_bp) })}
                {f.budget_alert === "over" && <Badge tone="neg">{t("common.overBudget")}</Badge>}
                {f.budget_alert === "warning" && <Badge tone="warn">{t("common.nearBudget")}</Badge>}
              </span>
            ) : (
              t("common.noBudgetSet")
            )
          }
          footer={f.budget_paise > 0 ? <ProgressBar bp={f.budget_used_bp} alert={f.budget_alert} /> : undefined}
        />
        <BigStat
          label={fmt(t("event.profitMargin"), { pct: pct(f.margin_bp) })}
          value={f.profit_paise}
          tone={f.profit_paise >= 0 ? "pos" : "neg"}
          sub={f.revenue_paise === 0 ? t("event.noRevenue") : t("event.revMinusExp")}
        />
      </div>

      {/* Cash picture (separate from profit) */}
      <Card className="mt-4 grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x">
        <CashCell label={t("event.cashReceived")} paise={f.cash_received_paise} tone="pos" sub={t("event.cashReceivedSub")} />
        <CashCell
          label={t("event.stillToCome")}
          paise={f.remaining_from_client_paise}
          sub={f.receivable_paise > 0 ? fmt(t("event.alreadyBilled"), { amt: formatINR(f.receivable_paise) }) : t("event.contractMinusReceived")}
        />
        <CashCell
          label={t("event.vendorBillsUnpaid")}
          paise={f.payable_paise}
          tone={f.payable_paise > 0 ? "neg" : undefined}
          sub={fmt(t("event.paidOutSoFar"), { amt: formatINR(f.cash_paid_paise) })}
        />
        <CashCell
          label={t("money.advances")}
          paise={f.client_advance_paise}
          sub={fmt(t("event.advancesSub"), { amt: formatINR(f.vendor_advance_paise) })}
        />
      </Card>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-6">
          <BudgetSection ev={ev} canEdit={can.manageEvents} />

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between px-6 pt-6">
              <Label>{t("event.moneyInOut")}</Label>
              <Link href={`/transactions?event_id=${ev.id}`} className="text-[14px] font-semibold text-brand">
                {t("event.openInTxns")}
              </Link>
            </div>
            {txns.isLoading ? (
              <div className="p-6">
                <Skeleton className="h-40" />
              </div>
            ) : txns.isError ? (
              <div className="p-6">
                <ErrorState error={txns.error} onRetry={() => txns.refetch()} />
              </div>
            ) : !txns.data?.items.length ? (
              <div className="p-6">
                <EmptyState
                  title={t("event.noEntries")}
                  sub={t("event.noEntriesSub")}
                  action={<Button onClick={() => entry.openTxn("expense", { event_id: ev.id })}>{t("action.addExpense")}</Button>}
                />
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {txns.data.items.map((tx) => (
                  <TxnRow key={tx.id} t={tx} />
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <TaskList eventId={ev.id} tasks={ev.tasks} canEdit={can.manageEvents} />
          <Card className="overflow-hidden">
            <div className="px-6 pt-6">
              <Label>{t("doc.eventDocs")}</Label>
            </div>
            {!docs.data ? (
              <Skeleton className="m-6 h-20" />
            ) : docs.data.length ? (
              <div className="mt-3">
                <DocTable docs={docs.data} compact />
              </div>
            ) : (
              <p className="px-6 pb-6 pt-3 text-[14px] text-muted">{t("doc.noEventDocs")}</p>
            )}
          </Card>
          <Card className="p-6">
            <Label>{t("common.details")}</Label>
            <dl className="mt-4 divide-y divide-line text-[14.5px]">
              {(
                [
                  [t("common.client"), ev.client_id && ev.client_name ? <Link key="c" className="text-brand" href={clientHref(ev.client_id)}>{ev.client_name}</Link> : "—"],
                  [t("event.dates"), ev.start_date ? `${formatDate(ev.start_date, { year: true })}${ev.end_date && ev.end_date !== ev.start_date ? ` → ${formatDate(ev.end_date, { year: true })}` : ""}` : t("common.notSet")],
                  [t("common.venue"), ev.venue || "—"],
                  [t("common.city"), ev.city || "—"],
                  [t("common.guests"), ev.guest_count ?? "—"],
                  [t("common.type"), tEnum(t, "eventType", ev.event_type)],
                  [t("event.alsoCalled"), ev.aliases.length ? ev.aliases.join(", ") : "—"],
                ] as [string, React.ReactNode][]
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-2.5">
                  <dt className="text-muted">{k}</dt>
                  <dd className="text-right font-medium">{v}</dd>
                </div>
              ))}
            </dl>
            {ev.notes && (
              <div className="mt-4 whitespace-pre-wrap rounded-xl bg-card-soft p-4 text-[14.5px] text-ink-2">{ev.notes}</div>
            )}
          </Card>
        </div>
      </div>

      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("event.deleteTitle")}
        description={t("event.deleteDesc")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              {t("event.keep")}
            </Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>
              {t("event.deleteBtn")}
            </Button>
          </>
        }
      >
        <p className="text-[15px] text-ink-2">
          {fmt(t("event.deleteBody"), { name: ev.name })}
        </p>
      </Dialog>
    </div>
  );
}

function BigStat({
  label,
  value,
  sub,
  tone,
  footer,
}: {
  label: string;
  value: number;
  sub?: React.ReactNode;
  tone?: "pos" | "neg";
  footer?: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col p-6">
      <Label>{label}</Label>
      <div className={`mt-4 text-[32px] font-extrabold leading-none tracking-tight num ${tone === "pos" ? "text-pos" : tone === "neg" ? "text-neg" : ""}`}>
        {formatCompact(value)}
      </div>
      <div className="mt-1 text-[13.5px] text-muted num">{formatINR(value)}</div>
      {sub && <div className="mt-3 text-[14px] text-muted">{sub}</div>}
      {footer && <div className="mt-3">{footer}</div>}
    </Card>
  );
}

function CashCell({ label, paise, sub, tone }: { label: string; paise: number; sub?: string; tone?: "pos" | "neg" }) {
  return (
    <div className="p-5">
      <Label className="text-[11px]">{label}</Label>
      <Money paise={paise} tone={tone} className="mt-2 block text-[22px] font-bold tracking-tight" />
      {sub && <div className="mt-1 text-[13px] text-muted">{sub}</div>}
    </div>
  );
}
