"use client";

import type { ReactNode } from "react";
import { formatDate, formatINR } from "@/lib/format";
import { useOrgLogo } from "@/lib/logo";
import { useSession } from "@/lib/session";
import type { ClientDoc, DocLine, DocParty } from "@/lib/types";

/**
 * The client-facing document, laid out like the business's own sheets: a letterhead band,
 * then the "Quotation" sheet or the monthly "Work Sheet". Same markup on screen and on paper
 * (Print → Save as PDF).
 */
export function DocPaper({ doc }: { doc: ClientDoc }) {
  return (
    <article
      className="doc-paper mx-auto max-w-[900px] overflow-hidden rounded-2xl border border-line bg-white text-[13.5px] text-[#141414] shadow-card print:max-w-none print:rounded-none print:border-0 print:shadow-none"
      style={{ printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}
    >
      <Letterhead business={doc.business} />
      <div className="px-6 pb-8 sm:px-8 print:px-0">
        {doc.kind === "work_order" ? <WorkSheet doc={doc} /> : <Quotation doc={doc} />}
        <Closing doc={doc} />
      </div>
    </article>
  );
}

export const BAND = "bg-[#dfe9f4]";
export const GRID = "border border-[#1f1f1f]";

export function Letterhead({ business }: { business: DocParty }) {
  const logo = useOrgLogo();
  const place = [business.city, business.state].filter(Boolean).join(", ");
  const address = [business.address, place && !business.address?.includes(place) ? place : null].filter(Boolean);
  return (
    <div className={`doc-letterhead flex flex-wrap items-center justify-between gap-4 px-6 py-5 sm:px-8 ${BAND}`}>
      <div className="min-w-0">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt={business.name} className="max-h-20 max-w-[320px] object-contain" />
        ) : (
          <div className="text-[24px] font-extrabold uppercase tracking-tight text-[#2f6f9f]">{business.name}</div>
        )}
      </div>
      <div className="max-w-[440px] text-right text-[12.5px] font-semibold leading-relaxed text-[#2b3440]">
        {address.map((a) => (
          <div key={a} className="whitespace-pre-line">
            {a}
          </div>
        ))}
        {business.email && <div>EMAIL ID - {business.email}</div>}
        {business.phone && <div>MOB NO - {business.phone}</div>}
        {business.gstin && <div>GSTIN - {business.gstin}</div>}
      </div>
    </div>
  );
}

export function SheetTitle({ children, number }: { children: ReactNode; number?: string }) {
  return (
    <div className="relative mt-6 mb-5 text-center">
      <h2 className="text-[16px] font-bold underline underline-offset-4">{children}</h2>
      {number && <div className="absolute right-0 top-0.5 text-[12px] font-semibold text-[#555]">{number}</div>}
    </div>
  );
}

export function InfoRows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="mb-5 space-y-1">
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-2">
          <dt className="w-[130px] shrink-0 font-bold uppercase">{k} -</dt>
          <dd className="min-w-0 whitespace-pre-line">{v || ""}</dd>
        </div>
      ))}
    </dl>
  );
}

function clientAddress(c: DocParty | null): string {
  if (!c) return "";
  return [c.company, c.address, c.city].filter(Boolean).join(", ");
}

/* ------------------------------------------------------------------ Quotation */

function Quotation({ doc }: { doc: ClientDoc }) {
  const { t } = useSession();
  const anyGst = doc.lines.some((l) => l.gst_rate_bp > 0);
  const anyDetails = doc.lines.some((l) => l.details);
  const span = anyDetails ? 5 : 4;
  return (
    <>
      <SheetTitle number={doc.number}>{t("doc.sheet.quotation")}</SheetTitle>
      <InfoRows
        rows={[
          [t("doc.sheet.clientName"), doc.client?.name],
          [t("doc.sheet.address"), clientAddress(doc.client)],
          [t("doc.date"), formatDate(doc.event_date ?? doc.doc_date, { year: true })],
          [t("doc.sheet.venue"), doc.venue],
          [t("doc.event"), doc.event_name ?? doc.title],
        ]}
      />
      <table className={`w-full border-collapse ${GRID}`}>
        <thead>
          <tr className={`${BAND} text-[12px] font-bold uppercase`}>
            <th className={`${GRID} w-14 px-2 py-2`}>{t("doc.sheet.srNo")}</th>
            <th className={`${GRID} px-2 py-2 text-left`}>{t("doc.sheet.particulars")}</th>
            {anyDetails && <th className={`${GRID} px-2 py-2 text-left`}>{t("doc.sheet.details")}</th>}
            <th className={`${GRID} w-14 px-2 py-2`}>{t("doc.qty")}</th>
            <th className={`${GRID} w-28 px-2 py-2 text-right`}>{t("doc.rate")}</th>
            <th className={`${GRID} w-32 px-2 py-2 text-right`}>{t("doc.amount")}</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l) => (
            <tr key={l.id} className="align-top">
              <td className={`${GRID} px-2 py-1.5 text-center`}>{l.line_no}</td>
              <td className={`${GRID} px-2 py-1.5`}>
                {l.description}
                {l.gst_rate_bp > 0 && <span className="ml-1 text-[11.5px] text-[#555]">(+{l.gst_rate_bp / 100}% GST)</span>}
              </td>
              {anyDetails && <td className={`${GRID} px-2 py-1.5`}>{l.details}</td>}
              <td className={`${GRID} px-2 py-1.5 text-center num`}>{fmtNum(l.quantity)}</td>
              <td className={`${GRID} px-2 py-1.5 text-right num`}>{formatINR(l.rate_paise)}</td>
              <td className={`${GRID} px-2 py-1.5 text-right num`}>{formatINR(l.amount_paise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {anyGst && (
            <>
              <TotalRow span={span} label={t("doc.subtotal")} value={doc.subtotal_paise} />
              <TotalRow span={span} label={t("doc.gst")} value={doc.tax_paise} />
            </>
          )}
          <TotalRow span={span} label={t("doc.total")} value={doc.total_paise} strong />
        </tfoot>
      </table>
      {doc.valid_until && (
        <p className="mt-2 text-[12.5px] text-[#444]">
          {t("doc.validUntil")}: {formatDate(doc.valid_until, { year: true })}
        </p>
      )}
    </>
  );
}

export function TotalRow({
  span,
  label,
  value,
  strong,
  tone,
}: {
  span: number;
  label: string;
  value: number;
  strong?: boolean;
  tone?: string;
}) {
  return (
    <tr className={strong ? `${BAND} font-bold` : undefined}>
      <td colSpan={span} className={`${GRID} px-2 py-1.5 text-right uppercase ${tone ?? ""}`}>
        {label}
      </td>
      <td className={`${GRID} px-2 py-1.5 text-right num ${tone ?? ""}`}>{formatINR(value)}</td>
    </tr>
  );
}

/* ------------------------------------------------------------------ Work sheet */

type Group = { key: string; lines: DocLine[]; amount: number; days: number | null };

/** Consecutive lines with the same date, bill no and venue are one booking on the sheet. */
export function groupLines(lines: DocLine[]): Group[] {
  const out: Group[] = [];
  for (const l of lines) {
    const key = `${l.line_date ?? ""}|${l.bill_no ?? ""}|${l.venue ?? ""}`;
    const last = out[out.length - 1];
    if (last && last.key === key) last.lines.push(l);
    else out.push({ key, lines: [l], amount: 0, days: null });
  }
  for (const g of out) {
    g.amount = g.lines.reduce((s, l) => s + l.amount_paise + l.tax_paise, 0);
    const d = g.lines[0].days;
    g.days = g.lines.every((l) => l.days === d) ? d : null;
  }
  return out;
}

function WorkSheet({ doc }: { doc: ClientDoc }) {
  const { t } = useSession();
  const month = new Date(`${doc.doc_date}T00:00:00`)
    .toLocaleDateString("en-IN", { month: "long", year: "numeric" })
    .toUpperCase();
  const groups = groupLines(doc.lines);
  const balance = doc.received_paise != null ? Math.max(doc.total_paise - doc.received_paise, 0) : null;
  const cell = `${GRID} px-2 py-1.5`;
  return (
    <>
      <SheetTitle number={doc.number}>
        {t("doc.sheet.workSheet")} {month}
      </SheetTitle>
      <InfoRows
        rows={[
          [t("doc.sheet.clientName"), doc.client?.name],
          [t("doc.sheet.address"), clientAddress(doc.client)],
          ...(doc.event_name ? ([[t("doc.event"), doc.event_name]] as [string, ReactNode][]) : []),
        ]}
      />
      <table className={`w-full border-collapse ${GRID}`}>
        <thead>
          <tr className={`${BAND} text-[12px] font-bold uppercase`}>
            <th className={`${GRID} w-28 px-2 py-2`}>{t("doc.date")}</th>
            <th className={`${GRID} w-20 px-2 py-2`}>{t("doc.sheet.billNo")}</th>
            <th className={`${GRID} px-2 py-2`}>{t("doc.sheet.venue")}</th>
            <th className={`${GRID} px-2 py-2`}>{t("doc.sheet.elements")}</th>
            <th className={`${GRID} w-12 px-2 py-2`}>{t("doc.qty")}</th>
            <th className={`${GRID} w-12 px-2 py-2`}>{t("doc.sheet.days")}</th>
            <th className={`${GRID} w-28 px-2 py-2 text-right`}>{t("doc.amount")}</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) =>
            g.lines.map((l, i) => (
              <tr key={l.id} className="align-top">
                {i === 0 && (
                  <>
                    <td rowSpan={g.lines.length} className={`${cell} whitespace-nowrap text-center`}>
                      {l.line_date ? formatDate(l.line_date, { year: true }) : ""}
                    </td>
                    <td rowSpan={g.lines.length} className={`${cell} text-center`}>
                      {l.bill_no}
                    </td>
                    <td rowSpan={g.lines.length} className={cell}>
                      {l.venue}
                    </td>
                  </>
                )}
                <td className={cell}>{l.description}</td>
                <td className={`${cell} text-center num`}>{fmtNum(l.quantity)}</td>
                {g.days != null ? (
                  i === 0 && (
                    <td rowSpan={g.lines.length} className={`${cell} text-center num`}>
                      {fmtNum(g.days)}
                    </td>
                  )
                ) : (
                  <td className={`${cell} text-center num`}>{fmtNum(l.days)}</td>
                )}
                {i === 0 && (
                  <td rowSpan={g.lines.length} className={`${cell} text-right font-semibold num`}>
                    {formatINR(g.amount)}
                  </td>
                )}
              </tr>
            )),
          )}
        </tbody>
        <tfoot>
          {doc.tax_paise > 0 && (
            <>
              <TotalRow span={6} label={t("doc.subtotal")} value={doc.subtotal_paise} />
              <TotalRow span={6} label={t("doc.gst")} value={doc.tax_paise} />
            </>
          )}
          <TotalRow span={6} label={t("doc.total")} value={doc.total_paise} strong />
          {doc.received_paise != null && (
            <>
              <TotalRow span={6} label={t("doc.received")} value={doc.received_paise} />
              <TotalRow span={6} label={t("doc.balance")} value={balance ?? 0} strong tone="text-[#1f3fbf]" />
            </>
          )}
        </tfoot>
      </table>
    </>
  );
}

/* ------------------------------------------------------------------ shared footer */

function Closing({ doc }: { doc: ClientDoc }) {
  const { t } = useSession();
  return (
    <>
      {(doc.notes || doc.terms) && (
        <section className="mt-6 grid gap-5 sm:grid-cols-2">
          {doc.notes && <Block title={t("doc.notes")} body={doc.notes} />}
          {doc.terms && <Block title={t("doc.terms")} body={doc.terms} />}
        </section>
      )}
      <Signature business={doc.business.name} />
    </>
  );
}

export function Signature({ business }: { business: string }) {
  const { t } = useSession();
  return (
    <footer className="mt-12 flex justify-end text-[13px]">
      <div className="text-right">
        <div className="mb-12 font-bold">
          {t("doc.sheet.for")} {business}
        </div>
        <div className="border-t border-[#555] pt-1.5 text-[#444]">{t("doc.signature")}</div>
      </div>
    </footer>
  );
}

export function fmtNum(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

function Block({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <div className="text-[12px] font-bold uppercase">{title}</div>
      <p className="mt-1 whitespace-pre-line text-[13px] text-[#333]">{body}</p>
    </div>
  );
}
