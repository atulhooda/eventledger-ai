"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Mail, MapPin, Phone } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { api } from "@/lib/api";
import { eventHref, recordIdParam } from "@/lib/routes";
import { fmt, tEnum } from "@/i18n/dict";
import { formatCompact, formatDate } from "@/lib/format";
import { useInvalidateFinancials } from "@/lib/queries";
import { useCan, useSession } from "@/lib/session";
import type { EventItem } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import { StatementCard } from "@/components/parties/shared";
import { Badge, Button, Card, EmptyState, ErrorState, Label, Money, Skeleton, Stat, useToast } from "@/components/ui";

const PIPELINE = new Set(["enquiry", "discussion", "quotation_sent", "negotiation"]);

function statusTone(s: string): "neutral" | "pos" | "neg" | "warn" | "brand" {
  if (PIPELINE.has(s)) return "warn";
  if (s === "completed") return "pos";
  if (s === "cancelled") return "neutral";
  return "brand";
}

function EventList({ events, empty }: { events: EventItem[]; empty: string }) {
  const { t } = useSession();
  if (!events.length) return <div className="py-3 text-[14.5px] text-muted">{empty}</div>;
  return (
    <ul className="divide-y divide-line">
      {events.map((e) => (
        <li key={e.id}>
          <Link href={eventHref(e.id)} className="flex items-center justify-between gap-3 py-3 hover:text-brand">
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold">{e.name}</div>
              <div className="text-[13.5px] text-muted">
                {tEnum(t, "eventType", e.event_type)}
                {e.start_date && ` · ${formatDate(e.start_date, { year: true })}`}
                {e.contract_value_paise > 0 && ` · ${formatCompact(e.contract_value_paise)}`}
              </div>
            </div>
            <Badge tone={statusTone(e.status)}>{tEnum(t, "eventStatus", e.status)}</Badge>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function ClientDetailPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <ClientFromQuery />
    </Suspense>
  );
}

/** The client id comes from ?id= because the app is a static export (see lib/routes.ts). */
function ClientFromQuery() {
  // Only a record id (a UUID) ever reaches the API; anything else is "could not load".
  const id = recordIdParam(useSearchParams(), "id");
  return id ? <ClientDetail key={id} id={id} /> : <ErrorState error={null} />;
}

function ClientDetail({ id }: { id: string }) {
  const { orgId, t } = useSession();
  const can = useCan();
  const entry = useEntry();
  const toast = useToast();
  const router = useRouter();
  const invalidate = useInvalidateFinancials();

  const cq = useQuery({ queryKey: ["client", orgId, id], queryFn: () => api.client(id) });
  const eq = useQuery({ queryKey: ["events", orgId, "client", id], queryFn: () => api.clientEvents(id) });
  const sq = useQuery({ queryKey: ["statement", orgId, "client", id], queryFn: () => api.clientStatement(id) });
  const c = cq.data;

  const archive = useMutation({
    mutationFn: () => api.patchClient(id, { is_active: !c?.is_active }),
    onSuccess: async (r) => {
      await invalidate();
      toast(r.is_active ? t("client.restored") : t("client.archived"));
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotUpdate"), "neg"),
  });
  const del = useMutation({
    mutationFn: () => api.deleteClient(id),
    onSuccess: async () => {
      await invalidate();
      toast(t("client.deleted"));
      router.push("/clients");
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotDelete"), "neg"),
  });

  if (cq.isError) return <ErrorState error={cq.error} onRetry={() => cq.refetch()} />;
  if (!c) return <Skeleton className="h-96" />;

  const events = eq.data ?? [];
  const pipeline = events.filter((e) => PIPELINE.has(e.status));
  const others = events.filter((e) => !PIPELINE.has(e.status));

  return (
    <div>
      <Link href="/clients" className="no-print mb-6 inline-flex items-center gap-1.5 text-[14px] font-semibold text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t("nav.clients")}
      </Link>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Label dot="brand">{t("common.client")}{c.company ? ` · ${c.company}` : ""}</Label>
          <h1 className="mt-3 text-[40px] font-extrabold leading-[1.02] tracking-[-0.035em] sm:text-[52px]">
            {c.name}
            <span className="text-brand">.</span>
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px] text-muted">
            {c.phone && (
              <a href={`tel:${c.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                <Phone className="size-4" /> <span className="num">{c.phone}</span>
              </a>
            )}
            {c.email && (
              <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                <Mail className="size-4" /> {c.email}
              </a>
            )}
            {c.city && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-4" /> {c.city}
              </span>
            )}
            {!c.is_active && <Badge>{t("common.archived")}</Badge>}
          </div>
          {c.aliases.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {c.aliases.map((a) => (
                <Badge key={a}>“{a}”</Badge>
              ))}
            </div>
          )}
        </div>
        <div className="no-print flex flex-wrap gap-2">
          <Button onClick={() => entry.openTxn("payment_in", { client_id: c.id })}>{t("action.receivePayment")}</Button>
          <Button variant="secondary" onClick={() => entry.openTxn("income", { client_id: c.id })}>
            {t("action.recordIncome")}
          </Button>
          {can.manageEvents && (
            <Button variant="secondary" onClick={() => entry.openEvent({ client_id: c.id })}>
              {t("client.newEvent")}
            </Button>
          )}
        </div>
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t("clients.totalBusiness")} value={formatCompact(c.total_business_paise)} sub={<Money paise={c.total_business_paise} />} />
        <Stat
          label={t("money.toReceive")}
          value={formatCompact(c.receivable_paise)}
          tone={c.receivable_paise > 0 ? "pos" : undefined}
          sub={c.receivable_paise > 0 ? t("client.billedNotPaid") : t("common.nothingPending")}
        />
        <Stat
          label={t("clients.advanceHeld")}
          value={formatCompact(c.advance_paise)}
          tone={c.advance_paise > 0 ? "brand" : undefined}
          sub={t("client.advanceSub")}
        />
        <Stat
          label={t("common.events")}
          value={c.event_count}
          sub={pipeline.length ? fmt(t("client.pipelineCount"), { n: pipeline.length }) : t("client.noOpen")}
        />
      </div>

      <div className="mb-6 grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        <Card className="p-6">
          <Label dot="warn">{t("client.pipeline")}</Label>
          {eq.isLoading ? <Skeleton className="mt-4 h-20" /> : <div className="mt-2"><EventList events={pipeline} empty={t("client.noOpenLong")} /></div>}
        </Card>
        <Card className="p-6">
          <Label>{t("common.events")}</Label>
          {eq.isLoading ? (
            <Skeleton className="mt-4 h-20" />
          ) : events.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title={t("common.noEventsYet")}
                action={can.manageEvents ? <Button onClick={() => entry.openEvent({ client_id: c.id })}>{t("action.createEvent")}</Button> : undefined}
              />
            </div>
          ) : (
            <div className="mt-2"><EventList events={others} empty={t("client.onlyEnquiries")} /></div>
          )}
        </Card>
      </div>

      <div className="mb-6">
        {sq.isError ? <ErrorState error={sq.error} onRetry={() => sq.refetch()} /> : sq.data ? <StatementCard st={sq.data} side="client" /> : <Skeleton className="h-60" />}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <Label>{t("client.detailsNotes")}</Label>
          <dl className="mt-3 divide-y divide-line text-[14.5px]">
            {[
              [t("common.company"), c.company],
              [t("common.address"), c.address],
              [t("common.gstin"), c.gstin],
              [t("client.foundVia"), c.source],
              [t("client.since"), formatDate(c.created_at, { year: true })],
            ]
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k} className="flex justify-between gap-6 py-2.5">
                  <dt className="text-muted">{k}</dt>
                  <dd className="text-right font-medium">{v}</dd>
                </div>
              ))}
          </dl>
          {c.notes ? <p className="mt-4 whitespace-pre-wrap rounded-xl bg-card-soft p-4 text-[14.5px] text-ink-2">{c.notes}</p> : null}
        </Card>
        {can.manageParties && (
          <Card className="no-print p-6">
            <Label>{t("common.manage")}</Label>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => entry.openParty("client", c)}>
                {t("action.edit")}
              </Button>
              <Button variant="secondary" loading={archive.isPending} onClick={() => archive.mutate()}>
                {c.is_active ? t("common.archive") : t("common.restore")}
              </Button>
              <Button
                variant="ghost"
                className="text-neg"
                loading={del.isPending}
                onClick={() => {
                  if (window.confirm(fmt(t("client.deleteConfirm"), { name: c.name }))) del.mutate();
                }}
              >
                {t("action.delete")}
              </Button>
            </div>
            <p className="mt-3 text-[13.5px] text-muted">
              {t("client.cantDelete")}
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}
