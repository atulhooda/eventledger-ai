"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { fmt, type Key } from "@/i18n/dict";
import { cn, formatDate, todayISO } from "@/lib/format";
import { eventHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import type { EventItem } from "@/lib/types";
import { Button, Card, EmptyState, ErrorState, PageHeader, Pills, Skeleton } from "@/components/ui";
import { ACTIVE, PIPELINE, StatusBadge, statusChip } from "@/components/events/status";

type Filter = "all" | "active" | "pipeline";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monthKey = (m: number) => `month.${m}` as Key;
const monthShortKey = (m: number) => `monthShort.${m}` as Key;

/** All date maths on "YYYY-MM-DD" strings via UTC so the browser timezone never shifts a day. */
const toUTC = (iso: string) => new Date(`${iso}T00:00:00Z`);
const fromUTC = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => {
  const d = toUTC(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUTC(d);
};
const shiftMonth = (ym: string, n: number) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return fromUTC(d).slice(0, 7);
};

function monthGrid(ym: string): string[] {
  const first = `${ym}-01`;
  const dow = (toUTC(first).getUTCDay() + 6) % 7; // Monday = 0
  const start = addDays(first, -dow);
  const lastDay = addDays(`${shiftMonth(ym, 1)}-01`, -1);
  const cells: string[] = [];
  for (let d = start; d <= lastDay || cells.length % 7 !== 0; d = addDays(d, 1)) cells.push(d);
  return cells;
}

const spanOf = (e: EventItem) => {
  const s = e.start_date!;
  const end = e.end_date && e.end_date >= s ? e.end_date : s;
  return [s, end] as const;
};

export default function CalendarPage() {
  const { t, orgId } = useSession();
  const today = todayISO();
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [filter, setFilter] = useState<Filter>("all");

  const q = useQuery({ queryKey: ["events", orgId, "list"], queryFn: () => api.events() });

  const cells = useMemo(() => monthGrid(month), [month]);
  const gridStart = cells[0];
  const gridEnd = cells[cells.length - 1];

  const dated = useMemo(
    () =>
      (q.data ?? [])
        .filter((e) => e.start_date)
        .filter((e) =>
          filter === "all" ? true : filter === "active" ? ACTIVE.includes(e.status) : PIPELINE.includes(e.status),
        )
        .sort((a, b) => a.start_date!.localeCompare(b.start_date!)),
    [q.data, filter],
  );

  const byDay = useMemo(() => {
    const m = new Map<string, EventItem[]>();
    for (const e of dated) {
      const [s, end] = spanOf(e);
      if (end < gridStart || s > gridEnd) continue;
      for (let d = s < gridStart ? gridStart : s; d <= end && d <= gridEnd; d = addDays(d, 1)) {
        const list = m.get(d) ?? [];
        list.push(e);
        m.set(d, list);
      }
    }
    return m;
  }, [dated, gridStart, gridEnd]);

  const monthStart = `${month}-01`;
  const monthEnd = addDays(`${shiftMonth(month, 1)}-01`, -1);
  const inMonth = dated.filter((e) => {
    const [s, end] = spanOf(e);
    return s <= monthEnd && end >= monthStart;
  });
  const undated = (q.data ?? []).filter((e) => !e.start_date).length;

  const [y, m] = month.split("-").map(Number);

  return (
    <div>
      <PageHeader eyebrow={t("nav.calendar")} title={t("page.calendar.title")} sub={t("page.calendar.sub")} />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setMonth((p) => shiftMonth(p, -1))} aria-label={t("cal.prev")}>
            <ChevronLeft className="size-4" />
          </Button>
          <div className="min-w-44 text-center text-[20px] font-extrabold tracking-tight">
            {t(monthKey(m))} {y}
          </div>
          <Button variant="secondary" size="sm" onClick={() => setMonth((p) => shiftMonth(p, 1))} aria-label={t("cal.next")}>
            <ChevronRight className="size-4" />
          </Button>
          {month !== today.slice(0, 7) && (
            <Button variant="ghost" size="sm" onClick={() => setMonth(today.slice(0, 7))}>
              {t("period.today")}
            </Button>
          )}
        </div>
        <Pills
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("action.all") },
            { value: "active", label: t("cal.activeFilter") },
            { value: "pipeline", label: t("events.pipeline") },
          ]}
        />
      </div>

      {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {q.isLoading && <Skeleton className="h-[560px]" />}

      {q.data && (
        <>
          {/* Desktop month grid */}
          <Card className="hidden overflow-hidden md:block">
            <div className="grid grid-cols-7 border-b border-line bg-card-soft">
              {WEEKDAYS.map((d) => (
                <div key={d} className="px-3 py-2.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  {t(`weekday.${d.toLowerCase()}` as Key)}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {cells.map((d, i) => {
                const outside = d.slice(0, 7) !== month;
                const isToday = d === today;
                const evs = byDay.get(d) ?? [];
                return (
                  <div
                    key={d}
                    className={cn(
                      "min-h-28 border-line p-2",
                      i % 7 !== 6 && "border-r",
                      i < cells.length - 7 && "border-b",
                      outside && "bg-black/[0.015]",
                    )}
                  >
                    <div
                      className={cn(
                        "mb-1 inline-flex size-7 items-center justify-center rounded-full text-[13px] font-semibold num",
                        outside && "text-faint",
                        isToday && "bg-brand text-white",
                      )}
                    >
                      {Number(d.slice(8))}
                    </div>
                    <div className="space-y-1">
                      {evs.slice(0, 3).map((e) => {
                        const [s] = spanOf(e);
                        const continues = s < d && WEEKDAYS[(toUTC(d).getUTCDay() + 6) % 7] !== "Mon";
                        return (
                          <Link
                            key={e.id}
                            href={eventHref(e.id)}
                            title={`${e.name}${e.client_name ? ` · ${e.client_name}` : ""}`}
                            className={cn(
                              "block truncate rounded-md px-2 py-1 text-[12px] font-semibold leading-tight hover:opacity-85",
                              statusChip(e.status),
                              continues && "opacity-70",
                            )}
                          >
                            {continues ? "↳ " : ""}
                            {e.name}
                          </Link>
                        );
                      })}
                      {evs.length > 3 && <div className="px-2 text-[12px] font-medium text-muted">{fmt(t("cal.more"), { n: evs.length - 3 })}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* Mobile / list view */}
          <div className="md:hidden">
            {inMonth.length === 0 ? (
              <EmptyState title={t("cal.nothing")} sub={t("cal.nothingSub")} />
            ) : (
              <Card className="divide-y divide-line">
                {inMonth.map((e) => (
                  <MonthRow key={e.id} e={e} />
                ))}
              </Card>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted">
            <Legend cls={statusChip("confirmed")} label={t("cal.legendActive")} />
            <Legend cls={statusChip("enquiry")} label={t("events.pipeline")} />
            <Legend cls={statusChip("completed")} label={t("eventStatus.completed")} />
            <Legend cls={statusChip("cancelled")} label={t("eventStatus.cancelled")} />
            {undated > 0 && (
              <Link href="/events" className="ml-auto font-medium text-brand">
                {fmt(t(undated === 1 ? "cal.undatedOne" : "cal.undatedMany"), { n: undated })}
              </Link>
            )}
          </div>

          {/* Desktop agenda under the grid */}
          {inMonth.length > 0 && (
            <Card className="mt-6 hidden divide-y divide-line md:block">
              {inMonth.map((e) => (
                <MonthRow key={e.id} e={e} />
              ))}
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function MonthRow({ e }: { e: EventItem }) {
  const { t } = useSession();
  const [s, end] = spanOf(e);
  return (
    <Link href={eventHref(e.id)} className="flex items-center gap-4 px-5 py-4 hover:bg-card-soft">
      <div className="w-14 shrink-0 text-center">
        <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{t(monthShortKey(Number(s.slice(5, 7))))}</div>
        <div className="text-[24px] font-extrabold leading-none num">{Number(s.slice(8))}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15.5px] font-semibold">{e.name}</div>
        <div className="truncate text-[13.5px] text-muted">
          {[e.client_name, e.venue || e.city, end !== s ? fmt(t("cal.till"), { date: formatDate(end) }) : null].filter(Boolean).join(" · ")}
        </div>
      </div>
      <StatusBadge status={e.status} />
    </Link>
  );
}

function Legend({ cls, label }: { cls: string; label: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className={cn("inline-block h-3 w-5 rounded", cls)} />
      {label}
    </span>
  );
}
