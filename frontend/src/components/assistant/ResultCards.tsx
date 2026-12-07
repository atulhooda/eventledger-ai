"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { formatINR, cn } from "@/lib/format";
import { appHref, eventHref } from "@/lib/routes";
import type { AiCard, AiDailyReview } from "@/lib/types";
import { useAiT } from "@/i18n/ai";

/** Figures the tools computed on the server. Nothing here is calculated by the model. */
export function ResultCard({ card }: { card: AiCard }) {
  const t = useAiT();
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="truncate font-mono text-[11px] uppercase tracking-[0.2em] text-muted">{card.title}</div>
        {"link" in card && card.link && (
          <Link href={appHref(card.link)} className="flex shrink-0 items-center gap-1 text-[12.5px] font-semibold text-brand hover:underline">
            {t("ai.card.open")} <ArrowUpRight className="size-3.5" />
          </Link>
        )}
      </div>
      <div className="p-4">
        {card.type === "stats" && <Stats items={card.items} />}
        {card.type === "bars" && <Bars items={card.items} />}
        {card.type === "table" && <Table columns={card.columns} rows={card.rows} links={card.links} />}
        {card.type === "review" && <Review data={card.data} />}
      </div>
    </div>
  );
}

function Stats({ items }: { items: { label: string; value_paise: number }[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-3">
      {items.map((i) => (
        <div key={i.label} className="min-w-0">
          <div className="truncate text-[12.5px] text-muted">{i.label}</div>
          <div className={cn("text-[18px] font-bold tracking-tight num", i.value_paise < 0 && "text-neg")}>{formatINR(i.value_paise)}</div>
        </div>
      ))}
    </div>
  );
}

function Bars({ items }: { items: { label: string; value_paise: number }[] }) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value_paise)));
  if (!items.length) return <div className="text-[13.5px] text-muted">—</div>;
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.label}>
          <div className="flex items-baseline justify-between gap-3 text-[13.5px]">
            <span className="truncate text-ink-2">{i.label}</span>
            <span className="shrink-0 font-semibold num">{formatINR(i.value_paise)}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
            <div className="h-full rounded-full bg-brand" style={{ width: `${(Math.abs(i.value_paise) / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Table({ columns, rows, links }: { columns: string[]; rows: (string | number)[][]; links?: (string | null)[] }) {
  if (!rows.length) return <div className="text-[13.5px] text-muted">—</div>;
  return (
    <div className="-mx-4 -my-2 overflow-x-auto">
      <table className="w-full text-[13.5px]">
        <thead>
          <tr className="text-left text-[12px] text-muted">
            {columns.map((c, i) => (
              <th key={c} className={cn("px-4 py-2 font-medium", i > 0 && "text-right")}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, ci) => (
                <td key={ci} className={cn("px-4 py-2", ci > 0 && "text-right num", ci === 0 && "font-medium")}>
                  {ci === 0 && links?.[ri] ? (
                    <Link href={appHref(links[ri]!)} className="text-brand hover:underline">
                      {cell}
                    </Link>
                  ) : (
                    cell
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Review({ data }: { data: AiDailyReview }) {
  const t = useAiT();
  const tiles: [string, { count: number; total_paise: number }, string?][] = [
    [t("ai.review.received"), data.payments_received, "text-pos"],
    [t("ai.review.paid"), data.payments_made],
    [t("ai.review.expenses"), data.expenses],
    [t("ai.review.income"), data.income],
    [t("ai.review.toReceive"), data.to_receive_this_week],
    [t("ai.review.toPay"), data.to_pay_this_week],
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        {tiles.map(([label, v, tone]) => (
          <div key={label}>
            <div className="text-[12.5px] text-muted">
              {label} <span className="text-faint">· {v.count}</span>
            </div>
            <div className={cn("text-[17px] font-bold tracking-tight num", tone)}>{formatINR(v.total_paise)}</div>
          </div>
        ))}
      </div>
      {data.budget_warnings.length > 0 && (
        <div>
          <div className="mb-1 text-[12.5px] font-semibold text-warn">{t("ai.review.warnings")}</div>
          <ul className="space-y-1 text-[13.5px]">
            {data.budget_warnings.map((w) => (
              <li key={w.id}>
                <Link href={eventHref(w.id)} className="hover:underline">
                  {w.event}
                </Link>{" "}
                <span className="text-muted">· {w.used}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.upcoming_events.length > 0 && (
        <div>
          <div className="mb-1 text-[12.5px] text-muted">{t("ai.review.upcoming")}</div>
          <ul className="space-y-1 text-[13.5px]">
            {data.upcoming_events.map((e) => (
              <li key={e.id} className="flex justify-between gap-2">
                <Link href={eventHref(e.id)} className="truncate hover:underline">
                  {e.name}
                </Link>
                <span className="shrink-0 text-muted">{e.date}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.draft_entries + data.pending_ai_drafts > 0 && (
        <div className="text-[13px] text-warn">
          {t("ai.review.drafts")}: {data.draft_entries + data.pending_ai_drafts}
        </div>
      )}
    </div>
  );
}
