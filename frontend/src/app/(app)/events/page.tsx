"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarDays, MapPin, Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { formatCompact, formatDate, pct, titleCase } from "@/lib/format";
import { useCan, useSession } from "@/lib/session";
import type { EventItem } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Label, Money, PageHeader, Pills, ProgressBar, Skeleton } from "@/components/ui";
import { ACTIVE, PIPELINE, StatusBadge } from "@/components/events/status";

type Group = "all" | "pipeline" | "active" | "completed" | "cancelled";

function groupOf(e: EventItem): Exclude<Group, "all"> {
  if (PIPELINE.includes(e.status)) return "pipeline";
  if (ACTIVE.includes(e.status)) return "active";
  return e.status === "completed" ? "completed" : "cancelled";
}

export default function EventsPage() {
  const { t, orgId } = useSession();
  const can = useCan();
  const entry = useEntry();
  const [group, setGroup] = useState<Group>("all");
  const [search, setSearch] = useState("");

  const q = useQuery({ queryKey: ["events", orgId, "list"], queryFn: () => api.events() });

  const counts = useMemo(() => {
    const c: Record<Group, number> = { all: 0, pipeline: 0, active: 0, completed: 0, cancelled: 0 };
    for (const e of q.data ?? []) {
      c.all++;
      c[groupOf(e)]++;
    }
    return c;
  }, [q.data]);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((e) => {
      if (group !== "all" && groupOf(e) !== group) return false;
      if (!s) return true;
      return [e.name, e.client_name, e.venue, e.city, ...e.aliases].some((x) => x?.toLowerCase().includes(s));
    });
  }, [q.data, group, search]);

  return (
    <div>
      <PageHeader
        eyebrow={t("nav.events")}
        title={t("page.events.title")}
        sub={t("page.events.sub")}
        actions={can.manageEvents && <Button onClick={() => entry.openEvent()}>+ {t("action.createEvent")}</Button>}
      />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input className="pl-10" placeholder="Search event, client, venue…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Pills
          value={group}
          onChange={setGroup}
          options={[
            { value: "all", label: t("action.all"), count: counts.all },
            { value: "pipeline", label: "Pipeline", count: counts.pipeline },
            { value: "active", label: "Active", count: counts.active },
            { value: "completed", label: "Completed", count: counts.completed },
            { value: "cancelled", label: "Cancelled", count: counts.cancelled },
          ]}
        />
      </div>

      {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {q.isLoading && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-56" />
          ))}
        </div>
      )}
      {q.data && rows.length === 0 && (
        <EmptyState
          title={q.data.length === 0 ? "No events yet" : "No events match"}
          sub={q.data.length === 0 ? "Create an event to track its budget, payments and profit." : "Try another filter or search."}
          action={can.manageEvents && q.data.length === 0 ? <Button onClick={() => entry.openEvent()}>{t("action.createEvent")}</Button> : undefined}
        />
      )}
      {rows.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((e) => (
            <EventCard key={e.id} e={e} />
          ))}
        </div>
      )}
    </div>
  );
}

function EventCard({ e }: { e: EventItem }) {
  const f = e.financials;
  const isPipeline = PIPELINE.includes(e.status);
  return (
    <Link href={`/events/${e.id}`} className="block">
      <Card className="flex h-full flex-col p-6 transition-shadow hover:shadow-md">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[17px] font-bold tracking-tight">{e.name}</div>
            <div className="truncate text-[14px] text-muted">{e.client_name ?? "No client yet"} · {titleCase(e.event_type)}</div>
          </div>
          <StatusBadge status={e.status} />
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13.5px] text-muted">
          <span className="flex items-center gap-1.5">
            <CalendarDays className="size-3.5" />
            {e.start_date ? formatDate(e.start_date, { year: true }) : "Date not set"}
          </span>
          {(e.venue || e.city) && (
            <span className="flex min-w-0 items-center gap-1.5">
              <MapPin className="size-3.5 shrink-0" />
              <span className="truncate">{e.venue || e.city}</span>
            </span>
          )}
        </div>

        <div className="mt-5 grid grid-cols-2 gap-4">
          <div>
            <Label className="text-[10.5px]">Contract</Label>
            <div className="mt-1 text-[18px] font-bold"><Money paise={e.contract_value_paise} compact /></div>
          </div>
          <div className="text-right">
            <Label className="justify-end text-[10.5px]">{isPipeline ? "Expected profit" : `Profit · ${pct(f?.margin_bp)}`}</Label>
            <div className="mt-1 text-[18px] font-bold">
              <Money paise={isPipeline ? f?.expected_profit_paise : f?.profit_paise} compact tone="auto" />
            </div>
          </div>
        </div>

        {f && e.budget_paise > 0 ? (
          <div className="mt-auto pt-5">
            <div className="mb-1.5 flex items-center justify-between text-[13px] text-muted">
              <span className="num">
                {formatCompact(f.expenses_paise)} spent of {formatCompact(f.budget_paise)}
              </span>
              {f.budget_alert !== "none" ? (
                <Badge tone={f.budget_alert === "over" ? "neg" : "warn"}>{f.budget_alert === "over" ? "Over budget" : "Near budget"}</Badge>
              ) : (
                <span className="num">{pct(f.budget_used_bp)}</span>
              )}
            </div>
            <ProgressBar bp={f.budget_used_bp} alert={f.budget_alert} />
          </div>
        ) : (
          <div className="mt-auto pt-5 text-[13px] text-muted">
            {f && f.expenses_paise > 0 ? `${formatCompact(f.expenses_paise)} spent · no budget set` : "No budget set"}
          </div>
        )}
      </Card>
    </Link>
  );
}
