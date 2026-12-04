"use client";

import { Download, Printer, Star } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { downloadCSV, rupees } from "@/lib/csv";
import { fmt, type T } from "@/i18n/dict";
import { cn, formatDate, formatINR, titleCase } from "@/lib/format";
import { useSession } from "@/lib/session";
import { VENDOR_CATEGORIES, type Statement, type VendorCategory } from "@/lib/types";
import { Button, Card, EmptyState, Label, Money } from "@/components/ui";

/** Pass `t` for the current language; without it the English label is returned (used for CSV). */
export function vendorCategoryLabel(c: string, t?: T): string {
  if (t && (VENDOR_CATEGORIES as readonly string[]).includes(c)) return t(`vendorCat.${c as VendorCategory}`);
  return c === "dj_sound" ? "DJ / Sound" : titleCase(c);
}

export function Stars({ rating }: { rating: number | null }) {
  const { t } = useSession();
  if (!rating) return <span className="text-faint">—</span>;
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={fmt(t("st.stars"), { n: rating })}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={cn("size-3.5", i <= rating ? "fill-warn text-warn" : "text-line-strong")} />
      ))}
    </span>
  );
}

export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  if (children == null || children === "") return null;
  return (
    <div className="flex justify-between gap-6 py-2.5 text-[14.5px]">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-medium break-words">{children}</dd>
    </div>
  );
}

export function maskAccount(n: string | null): string | null {
  if (!n) return null;
  const last = n.slice(-4);
  return `•••• ${last}`;
}

/** Party statement with running balance. `side` decides the plain-language meaning of the balance. */
export function StatementCard({ st, side }: { st: Statement; side: "client" | "vendor" }) {
  const { t } = useSession();
  const isClient = side === "client";
  // CSV headers stay in English (spreadsheets / accountants); on-screen labels are translated.
  const chargedLabel = isClient ? "Billed / refunded" : "Billed to you";
  const settledLabel = isClient ? "Received" : "Paid";
  const chargedText = t(isClient ? "st.chargedClient" : "st.chargedVendor");
  const settledText = t(isClient ? "common.received" : "common.paid");
  const bal = st.balance_paise;
  const balText =
    bal === 0
      ? t("st.settled")
      : isClient
        ? bal > 0
          ? fmt(t("st.clientOwes"), { name: st.party_name, amt: formatINR(bal) })
          : fmt(t("st.holdingAdvance"), { amt: formatINR(-bal) })
        : bal > 0
          ? fmt(t("st.youOwe"), { name: st.party_name, amt: formatINR(bal) })
          : fmt(t("st.vendorHolds"), { name: st.party_name, amt: formatINR(-bal) });

  function exportCSV() {
    downloadCSV(
      `${st.party_name.replace(/\s+/g, "-").toLowerCase()}-statement`,
      ["Date", "Description", "Event", `${chargedLabel} (₹)`, `${settledLabel} (₹)`, "Balance (₹)"],
      st.rows.map((r) => [r.date, r.description, r.event_name, rupees(r.charged_paise), rupees(r.settled_paise), rupees(r.balance_paise)]),
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-6">
        <div>
          <Label>{t("st.title")}</Label>
          <div className={cn("mt-2 text-[15.5px] font-semibold", bal > 0 ? (isClient ? "text-pos" : "text-neg") : "text-ink")}>{balText}</div>
        </div>
        <div className="no-print flex gap-2">
          <Button size="sm" variant="secondary" onClick={exportCSV} disabled={!st.rows.length}>
            <Download className="size-4" /> CSV
          </Button>
          <Button size="sm" variant="secondary" onClick={() => window.print()}>
            <Printer className="size-4" /> {t("action.print")}
          </Button>
        </div>
      </div>
      {st.rows.length === 0 ? (
        <div className="p-6">
          <EmptyState title={t("common.noEntriesYet")} sub={t(isClient ? "st.emptyClient" : "st.emptyVendor")} />
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-[14.5px]">
            <thead className="bg-card-soft">
              <tr className="border-y border-line text-left font-mono text-[11.5px] uppercase tracking-[0.2em] text-muted">
                <th className="px-6 py-3 font-medium">{t("common.date")}</th>
                <th className="px-4 py-3 font-medium">{t("common.description")}</th>
                <th className="px-4 py-3 text-right font-medium">{chargedText}</th>
                <th className="px-4 py-3 text-right font-medium">{settledText}</th>
                <th className="px-6 py-3 text-right font-medium">{t("common.balance")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {st.rows.map((r, i) => (
                <tr key={`${r.txn_id}-${i}`} className={cn(r.is_reversal && "text-muted")}>
                  <td className="whitespace-nowrap px-6 py-3 font-mono text-[13px]">{formatDate(r.date, { year: true })}</td>
                  <td className="px-4 py-3">
                    <Link href={`/transactions?open=${r.txn_id}`} className={cn("hover:text-brand", r.is_reversal && "italic")}>
                      {r.description}
                    </Link>
                    {r.event_name && <div className="text-[13px] text-muted">{r.event_name}</div>}
                  </td>
                  <td className="px-4 py-3 text-right">{r.charged_paise ? <Money paise={r.charged_paise} /> : ""}</td>
                  <td className="px-4 py-3 text-right">{r.settled_paise ? <Money paise={r.settled_paise} /> : ""}</td>
                  <td className="px-6 py-3 text-right font-semibold">
                    <Money paise={r.balance_paise} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-card-soft">
              <tr className="border-t border-line font-semibold">
                <td className="px-6 py-3" colSpan={2}>
                  {t("common.total")}
                </td>
                <td className="px-4 py-3 text-right">
                  <Money paise={st.total_charged_paise} />
                </td>
                <td className="px-4 py-3 text-right">
                  <Money paise={st.total_settled_paise} />
                </td>
                <td className="px-6 py-3 text-right">
                  <Money paise={st.balance_paise} />
                </td>
              </tr>
            </tfoot>
          </table>
          <p className="px-6 py-3 text-[13px] text-muted">
            {t(isClient ? "st.noteClient" : "st.noteVendor")}
          </p>
        </div>
      )}
    </Card>
  );
}
