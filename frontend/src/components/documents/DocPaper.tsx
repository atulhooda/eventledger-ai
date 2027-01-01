"use client";

import { formatDate, formatINR } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { ClientDoc, DocParty } from "@/lib/types";
import { LogoMark } from "@/components/shell/Logo";

/** The client-facing document. Same markup on screen and on paper (Print → Save as PDF). */
export function DocPaper({ doc }: { doc: ClientDoc }) {
  const { t } = useSession();
  const isWO = doc.kind === "work_order";
  const anyGst = doc.lines.some((l) => l.gst_rate_bp > 0);
  const balance = doc.received_paise != null ? Math.max(doc.total_paise - doc.received_paise, 0) : null;

  return (
    <article className="doc-paper mx-auto max-w-[860px] rounded-3xl border border-line bg-white p-8 text-[14px] text-[#141414] shadow-card sm:p-12 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-6 border-b border-[#e7e5e0] pb-6">
        <div className="flex items-start gap-3">
          <LogoMark className="size-11 shrink-0" />
          <div>
            <div className="text-[19px] font-bold tracking-tight">{doc.business.name}</div>
            <PartyLines p={doc.business} />
          </div>
        </div>
        <div className="text-right">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-[#6b6b6b]">{t(`doc.kind.${doc.kind}`)}</div>
          <div className="mt-1 text-[26px] font-extrabold tracking-tight">{doc.number}</div>
          <dl className="mt-2 space-y-0.5 text-[13px]">
            <Row k={t("doc.date")} v={formatDate(doc.doc_date, { year: true })} />
            {doc.valid_until && <Row k={t("doc.validUntil")} v={formatDate(doc.valid_until, { year: true })} />}
            {doc.event_name && <Row k={t("doc.event")} v={doc.event_name} />}
          </dl>
        </div>
      </div>

      <section className="grid gap-6 py-6 sm:grid-cols-2">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-[#6b6b6b]">{t("doc.billTo")}</div>
          {doc.client ? (
            <div className="mt-1.5">
              <div className="text-[16px] font-semibold">{doc.client.name}</div>
              {doc.client.company && <div>{doc.client.company}</div>}
              <PartyLines p={doc.client} />
            </div>
          ) : (
            <div className="mt-1.5 text-[#6b6b6b]">—</div>
          )}
        </div>
        {doc.title && (
          <div className="sm:text-right">
            <div className="mt-1.5 text-[16px] font-semibold">{doc.title}</div>
          </div>
        )}
      </section>

      <table className="w-full border-collapse text-[13.5px]">
        <thead>
          <tr className="border-y border-[#e7e5e0] bg-[#f6f5f2] text-left font-mono text-[10.5px] uppercase tracking-[0.16em] text-[#6b6b6b] print:bg-[#f6f5f2]">
            <th className="w-8 px-2 py-2.5 font-medium">#</th>
            <th className="px-2 py-2.5 font-medium">{t("doc.item")}</th>
            <th className="px-2 py-2.5 text-right font-medium">{t("doc.qty")}</th>
            <th className="px-2 py-2.5 text-right font-medium">{t("doc.rate")}</th>
            {anyGst && <th className="px-2 py-2.5 text-right font-medium">{t("doc.gst")}</th>}
            <th className="px-2 py-2.5 text-right font-medium">{t("doc.amount")}</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l) => (
            <tr key={l.id} className="border-b border-[#efede9] align-top">
              <td className="px-2 py-2.5 text-[#6b6b6b]">{l.line_no}</td>
              <td className="px-2 py-2.5">
                <div className="font-medium">{l.description}</div>
                {l.category && l.category !== l.description && <div className="text-[12px] text-[#6b6b6b]">{l.category}</div>}
              </td>
              <td className="px-2 py-2.5 text-right num">{fmtQty(l.quantity)}</td>
              <td className="px-2 py-2.5 text-right num">{formatINR(l.rate_paise)}</td>
              {anyGst && (
                <td className="px-2 py-2.5 text-right num">
                  {l.gst_rate_bp ? `${l.gst_rate_bp / 100}%` : "—"}
                </td>
              )}
              <td className="px-2 py-2.5 text-right font-semibold num">{formatINR(l.amount_paise + l.tax_paise)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="mt-5 flex justify-end">
        <dl className="w-full max-w-[320px] space-y-1.5 text-[14px]">
          <Total k={t("doc.subtotal")} v={formatINR(doc.subtotal_paise)} />
          {doc.tax_paise > 0 && <Total k={t("doc.gst")} v={formatINR(doc.tax_paise)} />}
          <div className="flex justify-between border-t border-[#141414] pt-2 text-[17px] font-extrabold">
            <dt>{t("doc.total")}</dt>
            <dd className="num">{formatINR(doc.total_paise)}</dd>
          </div>
          {isWO && doc.received_paise != null && (
            <>
              <Total k={t("doc.received")} v={formatINR(doc.received_paise)} />
              <div className="flex justify-between text-[15px] font-bold text-[#3b4bdf]">
                <dt>{t("doc.balance")}</dt>
                <dd className="num">{formatINR(balance)}</dd>
              </div>
            </>
          )}
        </dl>
      </section>

      {(doc.notes || doc.terms) && (
        <section className="mt-8 grid gap-6 border-t border-[#e7e5e0] pt-6 sm:grid-cols-2">
          {doc.notes && <Block title={t("doc.notes")} body={doc.notes} />}
          {doc.terms && <Block title={t("doc.terms")} body={doc.terms} />}
        </section>
      )}

      <footer className="mt-12 flex flex-wrap items-end justify-between gap-6 text-[13px] text-[#6b6b6b]">
        <div>{t("doc.thanks")}</div>
        <div className="text-right">
          <div className="mb-10 font-semibold text-[#141414]">{doc.business.name}</div>
          <div className="border-t border-[#c9c6bf] pt-1.5">{t("doc.signature")}</div>
        </div>
      </footer>
    </article>
  );
}

function fmtQty(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

function PartyLines({ p }: { p: DocParty }) {
  const place = [p.city, p.state].filter(Boolean).join(", ");
  return (
    <div className="mt-0.5 space-y-0.5 text-[13px] text-[#4a4a4a]">
      {p.address && <div className="whitespace-pre-line">{p.address}</div>}
      {place && !p.address?.includes(place) && <div>{place}</div>}
      {(p.phone || p.email) && <div>{[p.phone, p.email].filter(Boolean).join(" · ")}</div>}
      {p.gstin && <div>GSTIN {p.gstin}</div>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-end gap-3">
      <dt className="text-[#6b6b6b]">{k}</dt>
      <dd className="font-medium">{v}</dd>
    </div>
  );
}

function Total({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-[#4a4a4a]">{k}</dt>
      <dd className="num">{v}</dd>
    </div>
  );
}

function Block({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-[#6b6b6b]">{title}</div>
      <p className="mt-1.5 whitespace-pre-line text-[13px] text-[#333]">{body}</p>
    </div>
  );
}
