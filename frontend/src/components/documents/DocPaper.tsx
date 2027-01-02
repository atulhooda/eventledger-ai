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
      className="doc-paper mx-auto max-w-[900px] overflow-hidden rounded-2xl border border-line bg-white p-5 text-[#000] shadow-card sm:p-7 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none"
      style={{ printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}
    >
      {doc.kind === "work_order" ? <WorkSheet doc={doc} /> : <Quotation doc={doc} />}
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

/** Column widths of the business's quotation sheet, left to right. */
const Q_COLS = ["12.4%", "46.8%", "19%", "3.9%", "8.2%", "9.7%"];
const Q_BAND = "bg-[#dfe8f3]";
const Q_SOFT = "border border-[#cfd6e4]";
const Q_RULE = "border border-[#000]";
const Q_MIN_ROWS = 22;

function SoftRow({ band }: { band?: boolean }) {
  return (
    <tr className={`h-[24px] ${band ? Q_BAND : ""}`}>
      {Q_COLS.map((w) => (
        <td key={w} className={Q_SOFT} />
      ))}
    </tr>
  );
}

function Quotation({ doc }: { doc: ClientDoc }) {
  const logo = useOrgLogo();
  const b = doc.business;
  const info: [string, ReactNode][] = [
    ["CLIENT NAME", doc.client?.name],
    ["ADDRESS", clientAddress(doc.client)],
    ["DATE", formatDate(doc.event_date ?? doc.doc_date, { year: true })],
    ["VENUE", doc.venue],
    ["EVENT", doc.event_name ?? doc.title],
  ];
  const blanks = Math.max(Q_MIN_ROWS - doc.lines.length, 0);
  const cell = `${Q_RULE} px-1.5 py-1`;
  return (
    <table
      className="w-full table-fixed border-collapse text-[13px] leading-tight"
      style={{ fontFamily: '"Times New Roman", Times, serif' }}
    >
      <colgroup>
        {Q_COLS.map((w) => (
          <col key={w} style={{ width: w }} />
        ))}
      </colgroup>
      <tbody>
        {/* letterhead */}
        <tr className={Q_BAND}>
          <td colSpan={2} rowSpan={3} className={`${Q_SOFT} px-1 py-1 align-middle`}>
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt={b.name} className="max-h-[64px] max-w-[300px] object-contain" />
            ) : (
              <span className="text-[22px] font-bold uppercase text-[#3f7fa6]">{b.name}</span>
            )}
          </td>
          <td colSpan={4} className={`${Q_SOFT} px-1 py-0.5 text-right font-bold text-[#3b4452] whitespace-pre-line`}>
            {[b.address, b.address ? null : [b.city, b.state].filter(Boolean).join(", ")].filter(Boolean).join("\n")}
          </td>
        </tr>
        <tr className={Q_BAND}>
          <td colSpan={4} className={`${Q_SOFT} px-1 py-0.5 text-right font-bold text-[#3b4452]`}>
            EMAIL ID - {b.email ?? ""}
          </td>
        </tr>
        <tr className={Q_BAND}>
          <td colSpan={4} className={`${Q_SOFT} px-1 py-0.5 text-right font-bold text-[#3b4452]`}>
            MOB NO - {b.phone ?? ""}
          </td>
        </tr>
        <SoftRow band />
        <SoftRow />
        <tr className="h-[26px]">
          <td colSpan={6} className={`${Q_SOFT} text-center text-[15px] font-bold underline underline-offset-2`}>
            Quotation
          </td>
        </tr>
        <SoftRow />
        {info.map(([k, v]) => (
          <tr key={k} className="h-[24px]">
            <td colSpan={6} className={`${Q_SOFT} px-1 text-[14px]`}>
              <span className="font-bold">{k} -</span> {v || ""}
            </td>
          </tr>
        ))}
        <SoftRow />
        {/* the sheet's header band: left blank, as on the business's own sheet */}
        <tr className={`h-[24px] ${Q_BAND}`}>
          {Q_COLS.map((w) => (
            <td key={w} className={Q_SOFT} />
          ))}
        </tr>
        {doc.lines.map((l) => (
          <tr key={l.id} className="h-[26px] align-top">
            <td className={`${cell} text-center`}>{l.line_no}</td>
            <td className={cell}>{l.description}</td>
            <td className={cell}>{l.details}</td>
            <td className={`${cell} text-center`}>{fmtNum(l.quantity)}</td>
            <td className={`${cell} text-right`}>{formatINR(l.rate_paise)}</td>
            <td className={`${cell} text-right`}>{formatINR(l.amount_paise + l.tax_paise)}</td>
          </tr>
        ))}
        {Array.from({ length: blanks }, (_, i) => (
          <tr key={`b${i}`} className="h-[26px]">
            {Q_COLS.map((w) => (
              <td key={w} className={Q_RULE} />
            ))}
          </tr>
        ))}
        <tr className="h-[26px] font-bold">
          <td colSpan={5} className={`${cell} text-right`}>
            TOTAL
          </td>
          <td className={`${cell} text-right`}>{formatINR(doc.total_paise)}</td>
        </tr>
      </tbody>
    </table>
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

/** Column widths of the business's work sheet: DATE, BILL NO, VENUE, ELEMENTS, QTY, DAYS, AMOUNT. */
const W_COLS = ["15.2%", "8.3%", "21.9%", "29.4%", "4.9%", "6%", "14.3%"];
const W_HEAD = ["DATE", "BILL NO", "VENUE", "ELEMENTS", "QTY", "DAYS", "AMOUNT"];
const W_BAND = "bg-[#ddebf6]";
const W_RULE = "border-[1.5px] border-[#000]";
const W_MIN_ROWS = 24;

function WorkSheet({ doc }: { doc: ClientDoc }) {
  const logo = useOrgLogo();
  const b = doc.business;
  const month = new Date(`${doc.doc_date}T00:00:00`)
    .toLocaleDateString("en-IN", { month: "long", year: "numeric" })
    .toUpperCase();
  const groups = groupLines(doc.lines);
  const blanks = Math.max(W_MIN_ROWS - doc.lines.length, 0);
  const cell = `${W_RULE} px-1.5 py-1`;
  const address = [b.address, b.address ? null : [b.city, b.state].filter(Boolean).join(", ")]
    .filter(Boolean)
    .join("\n")
    .toUpperCase();
  return (
    <table
      className="w-full table-fixed border-collapse text-[12.5px] leading-tight"
      style={{ fontFamily: "Calibri, Carlito, 'Segoe UI', Arial, sans-serif" }}
    >
      <colgroup>
        {W_COLS.map((w) => (
          <col key={w} style={{ width: w }} />
        ))}
      </colgroup>
      <tbody>
        {/* letterhead */}
        <tr className={W_BAND}>
          <td colSpan={3} className="px-1.5 py-3 align-middle">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt={b.name} className="max-h-[52px] max-w-[270px] object-contain" />
            ) : (
              <span className="text-[20px] font-bold uppercase text-[#3f7fa6]">{b.name}</span>
            )}
          </td>
          <td colSpan={4} className="px-1.5 py-3 text-right text-[11.5px] font-bold leading-[1.45] text-[#2b2b2b]">
            <div className="whitespace-pre-line">{address}</div>
            <div className="mt-1">EMAIL ID - {b.email ?? ""}</div>
            <div className="mt-1">MOB NO - {b.phone ?? ""}</div>
          </td>
        </tr>
        <tr className="h-[22px]">
          <td colSpan={7} />
        </tr>
        <tr className="h-[22px]">
          <td colSpan={7} className="text-center text-[13px] font-bold underline underline-offset-2">
            WORK SHEET {month}
          </td>
        </tr>
        <tr className="h-[22px]">
          <td colSpan={7} />
        </tr>
        <tr className="h-[22px]">
          <td className="whitespace-nowrap px-1 font-bold">CLIENT NAME -</td>
          <td colSpan={6} className="px-1">
            {doc.client?.name ?? ""}
          </td>
        </tr>
        <tr className="h-[22px]">
          <td className="whitespace-nowrap px-1 pl-4 font-bold">ADDRESS -</td>
          <td colSpan={6} className="px-1">
            {clientAddress(doc.client)}
          </td>
        </tr>
        <tr className="h-[22px]">
          <td colSpan={7} />
        </tr>
        <tr className={`h-[22px] ${W_BAND}`}>
          {W_HEAD.map((h) => (
            <td key={h} className={`${W_RULE} px-0.5 text-center text-[12px] font-bold underline`}>
              {h}
            </td>
          ))}
        </tr>
        {groups.map((g) =>
          g.lines.map((l, i) => (
            <tr key={l.id} className="h-[22px] align-top">
              {i === 0 && (
                <>
                  <td rowSpan={g.lines.length} className={`${cell} text-center`}>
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
              <td className={`${cell} text-center`}>{fmtNum(l.quantity)}</td>
              {g.days != null ? (
                i === 0 && (
                  <td rowSpan={g.lines.length} className={`${cell} text-center`}>
                    {fmtNum(g.days)}
                  </td>
                )
              ) : (
                <td className={`${cell} text-center`}>{fmtNum(l.days)}</td>
              )}
              {i === 0 && (
                <td rowSpan={g.lines.length} className={`${cell} text-right`}>
                  {formatINR(g.amount)}
                </td>
              )}
            </tr>
          )),
        )}
        {Array.from({ length: blanks }, (_, i) => (
          <tr key={`b${i}`} className="h-[22px]">
            {W_COLS.map((w) => (
              <td key={w} className={W_RULE} />
            ))}
          </tr>
        ))}
        <tr className="h-[22px] font-bold">
          <td colSpan={6} className={`${cell} text-right`}>
            TOTAL
          </td>
          <td className={`${cell} text-right`}>{formatINR(doc.total_paise)}</td>
        </tr>
      </tbody>
    </table>
  );
}

/* ------------------------------------------------------------------ shared footer */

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
