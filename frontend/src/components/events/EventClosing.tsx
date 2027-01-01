"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, CircleAlert, Lock, Printer } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmt } from "@/i18n/dict";
import { formatDate, formatINR } from "@/lib/format";
import { eventHref } from "@/lib/routes";
import { useCan, useSession } from "@/lib/session";
import type { ClosingCheck, EventClosing } from "@/lib/types";
import { Button, Card, Dialog, ErrorState, Skeleton, useToast } from "@/components/ui";
import { BAND, GRID, InfoRows, Letterhead, SheetTitle, Signature } from "@/components/documents/DocPaper";

/**
 * Closing an event's accounts: client billing, vendor expenses, payments received and
 * pending, and the final profit, with what is still open. Read-only; printable.
 */
export function EventClosingView({ id }: { id: string }) {
  const { t, orgId, org } = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const q = useQuery({ queryKey: ["event", orgId, id, "closing"], queryFn: () => api.eventClosing(id) });

  const close = useMutation({
    mutationFn: () => api.patchEvent(id, { status: "completed" }),
    onSuccess: async () => {
      await Promise.all(["event", "events", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setConfirm(false);
      toast(t("close.closedToast"));
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotSave"), "neg"),
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data || !org) return <Skeleton className="h-[600px]" />;
  const s = q.data;
  const open = s.checks.filter((c) => !c.ok);

  return (
    <div>
      <div className="no-print mb-5 flex flex-wrap items-center justify-between gap-3">
        <Link href={eventHref(id)} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
          <ArrowLeft className="size-4" /> {s.event_name}
        </Link>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => window.print()}>
            <Printer className="size-4" /> {t("doc.print")}
          </Button>
          {can.manageEvents && s.status !== "completed" && (
            <Button size="sm" onClick={() => setConfirm(true)}>
              <Lock className="size-4" /> {t("close.markClosed")}
            </Button>
          )}
        </div>
      </div>

      <Card className="no-print mb-5 p-5">
        <div className="mb-3 flex items-center gap-2 text-[15px] font-bold">
          {s.ready_to_close ? <CheckCircle2 className="size-5 text-pos" /> : <CircleAlert className="size-5 text-warn" />}
          {s.ready_to_close ? t("close.ready") : fmt(t("close.notReady"), { n: open.length })}
        </div>
        <ul className="grid gap-2 sm:grid-cols-2">
          {s.checks.map((c) => (
            <CheckRow key={c.key} c={c} />
          ))}
        </ul>
      </Card>

      <article
        className="mx-auto max-w-[900px] overflow-hidden rounded-2xl border border-line bg-white text-[13.5px] text-[#141414] shadow-card print:max-w-none print:rounded-none print:border-0 print:shadow-none"
        style={{ printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}
      >
        <Letterhead business={{ ...org, name: org.legal_name || org.name }} />
        <div className="px-6 pb-8 sm:px-8 print:px-0">
          <SheetTitle>{t("close.title")}</SheetTitle>
          <InfoRows
            rows={[
              [t("doc.event"), s.event_name],
              [t("doc.sheet.clientName"), s.client_name],
              [t("doc.date"), dates(s)],
              [t("doc.sheet.venue"), s.venue],
            ]}
          />
          <Summary s={s} />
          <Vendors s={s} />
          <Payments s={s} />
          <Signature business={org.legal_name || org.name} />
        </div>
      </article>

      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("close.confirmTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              {t("doc.keep")}
            </Button>
            <Button loading={close.isPending} onClick={() => close.mutate()}>
              {t("close.markClosed")}
            </Button>
          </>
        }
      >
        <p className="text-[14.5px] text-ink-2">{s.ready_to_close ? t("close.confirmBody") : fmt(t("close.confirmOpen"), { n: open.length })}</p>
      </Dialog>
    </div>
  );
}

function dates(s: EventClosing): string {
  if (!s.start_date) return "";
  const a = formatDate(s.start_date, { year: true });
  return s.end_date && s.end_date !== s.start_date ? `${a} – ${formatDate(s.end_date, { year: true })}` : a;
}

function CheckRow({ c }: { c: ClosingCheck }) {
  const { t } = useSession();
  const text = c.ok
    ? t(`close.check.${c.key}.ok`)
    : fmt(t(`close.check.${c.key}.open`), { amt: formatINR(c.amount_paise), n: c.count });
  return (
    <li className={`flex items-start gap-2 rounded-xl px-3 py-2 text-[14px] ${c.ok ? "bg-pos-soft text-pos" : "bg-warn-soft text-warn"}`}>
      {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" />}
      <span className="font-medium">{text}</span>
    </li>
  );
}

function Summary({ s }: { s: EventClosing }) {
  const { t } = useSession();
  const row = (label: string, value: number, opts?: { note?: string; strong?: boolean; tone?: string }) => (
    <tr className={opts?.strong ? `${BAND} font-bold` : undefined}>
      <td className={`${GRID} px-3 py-2 ${opts?.tone ?? ""}`}>
        {label}
        {opts?.note && <span className="ml-1.5 text-[12px] font-normal text-[#555]">({opts.note})</span>}
      </td>
      <td className={`${GRID} w-44 px-3 py-2 text-right num ${opts?.tone ?? ""}`}>{formatINR(value)}</td>
    </tr>
  );
  return (
    <table className={`mb-6 w-full border-collapse ${GRID}`}>
      <tbody>
        {row(t("close.clientBilling"), s.client_billing_paise, s.billing_from_contract ? { note: t("close.fromContract") } : undefined)}
        {row(t("close.vendorExpenses"), s.vendor_expenses_paise)}
        {row(t("close.received"), s.received_paise)}
        {row(t("close.pendingClient"), s.pending_from_client_paise, s.pending_from_client_paise ? { tone: "text-[#b45309]" } : undefined)}
        {row(t("close.pendingVendors"), s.vendor_pending_paise, s.vendor_pending_paise ? { tone: "text-[#b45309]" } : undefined)}
        {row(t("close.profit"), s.profit_paise, {
          strong: true,
          tone: s.profit_paise < 0 ? "text-[#b91c1c]" : "text-[#15803d]",
          note: s.margin_bp != null ? fmt(t("close.margin"), { pct: (s.margin_bp / 100).toFixed(1) }) : undefined,
        })}
      </tbody>
    </table>
  );
}

function Vendors({ s }: { s: EventClosing }) {
  const { t } = useSession();
  if (!s.vendors.length) return null;
  const th = `${GRID} px-2 py-2`;
  const td = `${GRID} px-2 py-1.5`;
  const totals = s.vendors.reduce((a, v) => ({ b: a.b + v.billed_paise, p: a.p + v.paid_paise, o: a.o + v.pending_paise }), { b: 0, p: 0, o: 0 });
  return (
    <section className="mb-6">
      <h3 className="mb-2 text-[13px] font-bold uppercase">{t("close.vendorTitle")}</h3>
      <table className={`w-full border-collapse ${GRID}`}>
        <thead>
          <tr className={`${BAND} text-[12px] font-bold uppercase`}>
            <th className={`${th} text-left`}>{t("close.vendor")}</th>
            <th className={`${th} text-left`}>{t("close.work")}</th>
            <th className={`${th} w-32 text-right`}>{t("close.billAmount")}</th>
            <th className={`${th} w-32 text-right`}>{t("close.paid")}</th>
            <th className={`${th} w-32 text-right`}>{t("close.pending")}</th>
          </tr>
        </thead>
        <tbody>
          {s.vendors.map((v) => (
            <tr key={v.vendor_id ?? "other"}>
              <td className={td}>{v.vendor_id ? v.name : t("close.otherSpends")}</td>
              <td className={td}>{v.categories.join(", ")}</td>
              <td className={`${td} text-right num`}>{formatINR(v.billed_paise)}</td>
              <td className={`${td} text-right num`}>{formatINR(v.paid_paise)}</td>
              <td className={`${td} text-right num ${v.pending_paise ? "font-semibold text-[#b45309]" : ""}`}>{formatINR(v.pending_paise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className={`${BAND} font-bold`}>
            <td colSpan={2} className={`${td} text-right uppercase`}>
              {t("doc.total")}
            </td>
            <td className={`${td} text-right num`}>{formatINR(totals.b)}</td>
            <td className={`${td} text-right num`}>{formatINR(totals.p)}</td>
            <td className={`${td} text-right num`}>{formatINR(totals.o)}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

function Payments({ s }: { s: EventClosing }) {
  const { t } = useSession();
  if (!s.client_payments.length && !s.client_bills.length) return null;
  const th = `${GRID} px-2 py-2`;
  const td = `${GRID} px-2 py-1.5`;
  return (
    <section className="mb-6 grid gap-6">
      {s.client_bills.length > 0 && (
        <div>
          <h3 className="mb-2 text-[13px] font-bold uppercase">{t("close.billsTitle")}</h3>
          <table className={`w-full border-collapse ${GRID}`}>
            <thead>
              <tr className={`${BAND} text-[12px] font-bold uppercase`}>
                <th className={`${th} w-28`}>{t("doc.date")}</th>
                <th className={`${th} text-left`}>{t("close.bill")}</th>
                <th className={`${th} w-32 text-right`}>{t("doc.amount")}</th>
                <th className={`${th} w-32 text-right`}>{t("doc.received")}</th>
                <th className={`${th} w-32 text-right`}>{t("close.pending")}</th>
              </tr>
            </thead>
            <tbody>
              {s.client_bills.map((b) => (
                <tr key={b.txn_id}>
                  <td className={`${td} text-center`}>{formatDate(b.date, { year: true })}</td>
                  <td className={td}>{b.description}</td>
                  <td className={`${td} text-right num`}>{formatINR(b.amount_paise)}</td>
                  <td className={`${td} text-right num`}>{formatINR(b.settled_paise)}</td>
                  <td className={`${td} text-right num ${b.pending_paise ? "font-semibold text-[#b45309]" : ""}`}>{formatINR(b.pending_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s.client_payments.length > 0 && (
        <div>
          <h3 className="mb-2 text-[13px] font-bold uppercase">{t("close.paymentsTitle")}</h3>
          <table className={`w-full border-collapse ${GRID}`}>
            <thead>
              <tr className={`${BAND} text-[12px] font-bold uppercase`}>
                <th className={`${th} w-28`}>{t("doc.date")}</th>
                <th className={`${th} text-left`}>{t("close.method")}</th>
                <th className={`${th} text-left`}>{t("close.reference")}</th>
                <th className={`${th} w-32 text-right`}>{t("doc.amount")}</th>
              </tr>
            </thead>
            <tbody>
              {s.client_payments.map((p) => (
                <tr key={p.txn_id}>
                  <td className={`${td} text-center`}>{formatDate(p.date, { year: true })}</td>
                  <td className={td}>
                    {p.kind === "refund_out" ? t("close.refund") : p.method ? t(`method.${p.method}`) : ""}
                  </td>
                  <td className={td}>{p.reference}</td>
                  <td className={`${td} text-right num`}>{formatINR(p.amount_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
