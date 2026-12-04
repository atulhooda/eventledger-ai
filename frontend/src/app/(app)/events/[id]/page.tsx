"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Pencil, Trash2, Wallet } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatCompact, formatDate, formatINR, pct, titleCase } from "@/lib/format";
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
import { STATUS_LABEL, StatusBadge } from "@/components/events/status";

export default function EventWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const { orgId } = useSession();
  const can = useCan();
  const entry = useEntry();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const q = useQuery({ queryKey: ["event", orgId, id], queryFn: () => api.event(id) });
  const txns = useQuery({
    queryKey: ["transactions", orgId, { event_id: id }],
    queryFn: () => api.transactions({ event_id: id, limit: 100 }),
  });

  const setStatus = useMutation({
    mutationFn: (status: EventStatus) => api.patchEvent(id, { status }),
    onSuccess: async (ev) => {
      await Promise.all(["event", "events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast(`Status: ${STATUS_LABEL[ev.status]}`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : "Could not change status", "neg"),
  });

  const del = useMutation({
    mutationFn: () => api.deleteEvent(id),
    onSuccess: async () => {
      await Promise.all(["events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast("Event deleted");
      router.push("/events");
    },
    onError: (e) => {
      setConfirmDelete(false);
      toast(e instanceof Error ? e.message : "Could not delete", "neg");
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

  return (
    <div>
      <Link href="/events" className="mb-5 inline-flex items-center gap-1.5 text-[14px] font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> All events
      </Link>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Label dot="brand">
            {titleCase(ev.event_type)} {ev.start_date && `· ${formatDate(ev.start_date, { year: true })}`}
          </Label>
          <h1 className="mt-3 text-[36px] font-extrabold leading-[1.05] tracking-[-0.035em] sm:text-[48px]">
            {ev.name}
            <span className="text-brand">.</span>
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[15px] text-muted">
            <StatusBadge status={ev.status} />
            {ev.client_id && ev.client_name ? (
              <Link href={`/clients/${ev.client_id}`} className="font-medium text-brand">
                {ev.client_name}
              </Link>
            ) : (
              <span>No client</span>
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
                aria-label="Event status"
              >
                {EVENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </Select>
              <Button variant="secondary" onClick={() => entry.editEvent(ev)}>
                <Pencil className="size-4" /> Edit
              </Button>
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} aria-label="Delete event">
                <Trash2 className="size-4" />
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="mb-6 flex flex-wrap gap-2 no-print">
        <Button variant="secondary" onClick={() => entry.openTxn("expense", { event_id: ev.id })}>
          <ArrowUpRight className="size-4" /> Add expense
        </Button>
        <Button variant="secondary" onClick={() => entry.openTxn("payment_in", preset)}>
          <Wallet className="size-4" /> Payment received
        </Button>
        <Button variant="secondary" onClick={() => entry.openTxn("income", preset)}>
          <ArrowDownLeft className="size-4" /> Record income
        </Button>
        <Button variant="secondary" onClick={() => entry.openTxn("payment_out", { event_id: ev.id })}>
          <ArrowUpRight className="size-4" /> Pay vendor
        </Button>
      </div>

      {/* Profit picture (from the books) */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <BigStat label="Contract value" value={ev.contract_value_paise} sub={`Expected profit ${formatCompact(f.expected_profit_paise)}`} />
        <BigStat label="Revenue (billed)" value={f.revenue_paise} sub="Income booked to this event" />
        <BigStat
          label="Spent"
          value={f.expenses_paise}
          sub={
            f.budget_paise > 0 ? (
              <span className="flex items-center gap-2">
                of {formatCompact(f.budget_paise)} budget · {pct(f.budget_used_bp)}
                {f.budget_alert === "over" && <Badge tone="neg">Over budget</Badge>}
                {f.budget_alert === "warning" && <Badge tone="warn">Near budget</Badge>}
              </span>
            ) : (
              "No budget set"
            )
          }
          footer={f.budget_paise > 0 ? <ProgressBar bp={f.budget_used_bp} alert={f.budget_alert} /> : undefined}
        />
        <BigStat
          label={`Profit · margin ${pct(f.margin_bp)}`}
          value={f.profit_paise}
          tone={f.profit_paise >= 0 ? "pos" : "neg"}
          sub={f.revenue_paise === 0 ? "No revenue billed yet" : "Revenue − expenses"}
        />
      </div>

      {/* Cash picture (separate from profit) */}
      <Card className="mt-4 grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x">
        <CashCell label="Cash received" paise={f.cash_received_paise} tone="pos" sub="Money actually in from the client" />
        <CashCell
          label="Still to come from client"
          paise={f.remaining_from_client_paise}
          sub={f.receivable_paise > 0 ? `${formatINR(f.receivable_paise)} already billed` : "Contract value − received"}
        />
        <CashCell
          label="Vendor bills unpaid"
          paise={f.payable_paise}
          tone={f.payable_paise > 0 ? "neg" : undefined}
          sub={`${formatINR(f.cash_paid_paise)} paid out so far`}
        />
        <CashCell
          label="Advances"
          paise={f.client_advance_paise}
          sub={`From client · ${formatINR(f.vendor_advance_paise)} given to vendors`}
        />
      </Card>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-6">
          <BudgetSection ev={ev} canEdit={can.manageEvents} />

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between px-6 pt-6">
              <Label>Money in & out for this event</Label>
              <Link href={`/transactions?event_id=${ev.id}`} className="text-[14px] font-semibold text-brand">
                Open in Transactions →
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
                  title="No entries for this event yet"
                  sub="Add the first expense or the client's advance."
                  action={<Button onClick={() => entry.openTxn("expense", { event_id: ev.id })}>Add expense</Button>}
                />
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {txns.data.items.map((t) => (
                  <TxnRow key={t.id} t={t} />
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <TaskList eventId={ev.id} tasks={ev.tasks} canEdit={can.manageEvents} />
          <Card className="p-6">
            <Label>Details</Label>
            <dl className="mt-4 divide-y divide-line text-[14.5px]">
              {(
                [
                  ["Client", ev.client_id && ev.client_name ? <Link key="c" className="text-brand" href={`/clients/${ev.client_id}`}>{ev.client_name}</Link> : "—"],
                  ["Dates", ev.start_date ? `${formatDate(ev.start_date, { year: true })}${ev.end_date && ev.end_date !== ev.start_date ? ` → ${formatDate(ev.end_date, { year: true })}` : ""}` : "Not set"],
                  ["Venue", ev.venue || "—"],
                  ["City", ev.city || "—"],
                  ["Guests", ev.guest_count ?? "—"],
                  ["Type", titleCase(ev.event_type)],
                  ["Also called", ev.aliases.length ? ev.aliases.join(", ") : "—"],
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
        title="Delete this event?"
        description="Only events with no money entries can be deleted. Otherwise, mark it Cancelled."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>
              Delete event
            </Button>
          </>
        }
      >
        <p className="text-[15px] text-ink-2">
          “{ev.name}” and its checklist will be removed. This cannot be undone.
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
