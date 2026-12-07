"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Mail, MapPin, Phone } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import { api } from "@/lib/api";
import { eventHref, recordIdParam } from "@/lib/routes";
import { fmt } from "@/i18n/dict";
import { formatCompact, formatDate } from "@/lib/format";
import { useInvalidateFinancials } from "@/lib/queries";
import { useCan, useSession } from "@/lib/session";
import type { Txn } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import { DetailRow, StatementCard, Stars, maskAccount, vendorCategoryLabel } from "@/components/parties/shared";
import { Badge, Button, Card, EmptyState, ErrorState, Label, Money, Skeleton, Stat, useToast } from "@/components/ui";

export default function VendorDetailPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <VendorFromQuery />
    </Suspense>
  );
}

/** The vendor id comes from ?id= because the app is a static export (see lib/routes.ts). */
function VendorFromQuery() {
  // Only a record id (a UUID) ever reaches the API; anything else is "could not load".
  const id = recordIdParam(useSearchParams(), "id");
  return id ? <VendorDetail key={id} id={id} /> : <ErrorState error={null} />;
}

function VendorDetail({ id }: { id: string }) {
  const { orgId, t } = useSession();
  const can = useCan();
  const entry = useEntry();
  const toast = useToast();
  const router = useRouter();
  const invalidate = useInvalidateFinancials();

  const vq = useQuery({ queryKey: ["vendor", orgId, id], queryFn: () => api.vendor(id) });
  const sq = useQuery({ queryKey: ["statement", orgId, "vendor", id], queryFn: () => api.vendorStatement(id) });
  const hq = useQuery({
    queryKey: ["transactions", orgId, "vendor-rates", id],
    queryFn: () => api.transactions({ vendor_id: id, kind: ["expense"], status: "confirmed", limit: 200 }),
  });
  const v = vq.data;

  // Rate history: confirmed expenses grouped by event, newest first.
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; items: Txn[]; total: number; last: string }>();
    for (const tx of hq.data?.items ?? []) {
      const key = tx.event_id ?? "_general";
      const g = m.get(key) ?? { name: tx.event_name ?? t("vendor.general"), items: [], total: 0, last: tx.txn_date };
      g.items.push(tx);
      g.total += tx.amount_paise;
      if (tx.txn_date > g.last) g.last = tx.txn_date;
      m.set(key, g);
    }
    return [...m.entries()].sort((a, b) => b[1].last.localeCompare(a[1].last));
  }, [hq.data, t]);

  const archive = useMutation({
    mutationFn: () => api.patchVendor(id, { is_active: !v?.is_active }),
    onSuccess: async (r) => {
      await invalidate();
      toast(r.is_active ? t("vendor.restored") : t("vendor.archived"));
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotUpdate"), "neg"),
  });
  const del = useMutation({
    mutationFn: () => api.deleteVendor(id),
    onSuccess: async () => {
      await invalidate();
      toast(t("vendor.deleted"));
      router.push("/vendors");
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotDelete"), "neg"),
  });

  if (vq.isError) return <ErrorState error={vq.error} onRetry={() => vq.refetch()} />;
  if (!v) return <Skeleton className="h-96" />;

  return (
    <div>
      <Link href="/vendors" className="no-print mb-6 inline-flex items-center gap-1.5 text-[14px] font-semibold text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t("nav.vendors")}
      </Link>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Label dot="brand">
            {t("common.vendor")} · {vendorCategoryLabel(v.service_category, t)}
          </Label>
          <h1 className="mt-3 text-[40px] font-extrabold leading-[1.02] tracking-[-0.035em] sm:text-[52px]">
            {v.name}
            <span className="text-brand">.</span>
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px] text-muted">
            {v.phone && (
              <a href={`tel:${v.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                <Phone className="size-4" /> <span className="num">{v.phone}</span>
              </a>
            )}
            {v.email && (
              <a href={`mailto:${v.email}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                <Mail className="size-4" /> {v.email}
              </a>
            )}
            {v.city && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-4" /> {v.city}
              </span>
            )}
            <Stars rating={v.rating} />
            {!v.is_active && <Badge>{t("common.archived")}</Badge>}
          </div>
          {v.aliases.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {v.aliases.map((a) => (
                <Badge key={a}>“{a}”</Badge>
              ))}
            </div>
          )}
        </div>
        <div className="no-print flex flex-wrap gap-2">
          <Button onClick={() => entry.openTxn("payment_out", { vendor_id: v.id })}>{t("action.makePayment")}</Button>
          <Button variant="secondary" onClick={() => entry.openTxn("expense", { vendor_id: v.id })}>
            {t("vendor.addBill")}
          </Button>
        </div>
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t("vendors.totalSpent")} value={formatCompact(v.total_spent_paise)} sub={<Money paise={v.total_spent_paise} />} />
        <Stat
          label={t("money.toPay")}
          value={formatCompact(v.payable_paise)}
          tone={v.payable_paise > 0 ? "neg" : undefined}
          sub={v.payable_paise > 0 ? t("vendor.billsNotPaid") : t("common.nothingPending")}
        />
        <Stat
          label={t("vendors.advanceGiven")}
          value={formatCompact(v.advance_paise)}
          tone={v.advance_paise > 0 ? "brand" : undefined}
          sub={t("vendor.advanceSub")}
        />
        <Stat label={t("common.events")} value={v.event_count} sub={t("vendor.eventsSub")} />
      </div>

      <div className="mb-6">
        {sq.isError ? <ErrorState error={sq.error} onRetry={() => sq.refetch()} /> : sq.data ? <StatementCard st={sq.data} side="vendor" /> : <Skeleton className="h-60" />}
      </div>

      <Card className="mb-6 overflow-hidden">
        <div className="px-6 pt-6">
          <Label>{t("vendor.rateHistory")}</Label>
        </div>
        {hq.isLoading ? (
          <div className="p-6">
            <Skeleton className="h-32" />
          </div>
        ) : groups.length === 0 ? (
          <div className="p-6">
            <EmptyState title={t("vendor.noBills")} sub={t("vendor.noBillsSub")} />
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {groups.map(([key, g]) => (
              <li key={key} className="px-6 py-4">
                <div className="mb-2 flex items-center justify-between gap-3">
                  {key === "_general" ? (
                    <span className="text-[15.5px] font-semibold">{g.name}</span>
                  ) : (
                    <Link href={eventHref(key)} className="text-[15.5px] font-semibold hover:text-brand">
                      {g.name}
                    </Link>
                  )}
                  <Money paise={g.total} className="text-[15.5px] font-bold" />
                </div>
                <ul className="space-y-1">
                  {g.items.map((tx) => (
                    <li key={tx.id} className="flex items-center justify-between gap-3 text-[14px]">
                      <Link href={`/transactions?open=${tx.id}`} className="min-w-0 truncate text-ink-2 hover:text-brand">
                        <span className="font-mono text-[12.5px] text-muted">{formatDate(tx.txn_date, { year: true })}</span>{" "}
                        {tx.category_name}
                        {tx.description ? ` · ${tx.description}` : ""}
                      </Link>
                      <span className="flex items-center gap-2">
                        {tx.outstanding_paise ? <Badge tone="neg">{fmt(t("vendor.due"), { amt: formatCompact(tx.outstanding_paise) })}</Badge> : null}
                        <Money paise={tx.amount_paise} />
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <Label>{t("common.details")}</Label>
          <dl className="mt-3 divide-y divide-line">
            <DetailRow label={t("vendor.service")}>{vendorCategoryLabel(v.service_category, t)}</DetailRow>
            <DetailRow label={t("common.address")}>{v.address}</DetailRow>
            <DetailRow label={t("vendor.upi")}>{v.upi_id}</DetailRow>
            <DetailRow label={t("vendor.bankName")}>{v.bank_account_name}</DetailRow>
            <DetailRow label={t("vendor.accountNo")}>{maskAccount(v.bank_account_number)}</DetailRow>
            <DetailRow label={t("vendor.ifsc")}>{v.bank_ifsc}</DetailRow>
            <DetailRow label={t("common.gstin")}>{v.gstin}</DetailRow>
            <DetailRow label={t("common.pan")}>{v.pan}</DetailRow>
            <DetailRow label={t("vendor.since")}>{formatDate(v.created_at, { year: true })}</DetailRow>
          </dl>
          {v.agreed_rates && (
            <div className="mt-4">
              <div className="mb-1 text-[13px] font-semibold text-muted">{t("vendor.agreedRates")}</div>
              <p className="whitespace-pre-wrap rounded-xl bg-card-soft p-4 text-[14.5px] text-ink-2">{v.agreed_rates}</p>
            </div>
          )}
          {v.performance_notes && (
            <div className="mt-4">
              <div className="mb-1 text-[13px] font-semibold text-muted">{t("vendor.performance")}</div>
              <p className="whitespace-pre-wrap rounded-xl bg-warn-soft p-4 text-[14.5px] text-ink-2">{v.performance_notes}</p>
            </div>
          )}
        </Card>
        {can.manageParties && (
          <Card className="no-print p-6">
            <Label>{t("common.manage")}</Label>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => entry.openParty("vendor", v)}>
                {t("action.edit")}
              </Button>
              <Button variant="secondary" loading={archive.isPending} onClick={() => archive.mutate()}>
                {v.is_active ? t("common.archive") : t("common.restore")}
              </Button>
              <Button
                variant="ghost"
                className="text-neg"
                loading={del.isPending}
                onClick={() => {
                  if (window.confirm(fmt(t("vendor.deleteConfirm"), { name: v.name }))) del.mutate();
                }}
              >
                {t("action.delete")}
              </Button>
            </div>
            <p className="mt-3 text-[13.5px] text-muted">
              {t("vendor.cantDelete")}
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}
