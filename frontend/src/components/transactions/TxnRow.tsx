"use client";

import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Repeat, Trash2 } from "lucide-react";
import Link from "next/link";
import { fmt, type T } from "@/i18n/dict";
import { cn, formatDate, formatINR } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Txn, TxnKind } from "@/lib/types";
import { Badge } from "@/components/ui";

export const IN_KINDS: TxnKind[] = ["income", "payment_in", "refund_in"];
export const OUT_KINDS: TxnKind[] = ["expense", "payment_out", "refund_out"];

/** English labels (kept for CSV/exports). UI should use `kindLabel(t, kind)`. */
export const KIND_LABEL: Record<TxnKind, string> = {
  expense: "Expense",
  income: "Income",
  payment_in: "Payment received",
  payment_out: "Paid to vendor",
  advance_adjust_in: "Advance used",
  advance_adjust_out: "Vendor advance used",
  transfer: "Transfer",
  refund_out: "Refund to client",
  refund_in: "Refund from vendor",
  opening_balance: "Opening balance",
};

export function kindLabel(tr: T | undefined, k: TxnKind): string {
  return tr ? tr(`kind.${k}`) : KIND_LABEL[k];
}

export function direction(k: TxnKind): "in" | "out" | "neutral" {
  if (IN_KINDS.includes(k)) return "in";
  if (OUT_KINDS.includes(k)) return "out";
  return "neutral";
}

/** Pass `tr` (the session translator) to get labels in the current language. */
export function txnTitle(t: Txn, tr?: T): string {
  if (t.description) return t.description;
  if (t.kind === "expense" || t.kind === "income") return t.category_name ?? kindLabel(tr, t.kind);
  if (t.kind === "transfer") return `${t.money_account_name ?? "—"} → ${t.to_money_account_name ?? "—"}`;
  return kindLabel(tr, t.kind);
}

/** `onDelete`, when given, adds a delete button to a draft row (confirmed entries are never deleted). */
export function TxnRow({ t, href, onDelete }: { t: Txn; href?: string; onDelete?: (t: Txn) => void }) {
  const { t: tr } = useSession();
  const dir = direction(t.kind);
  const Icon = dir === "in" ? ArrowDownLeft : dir === "out" ? ArrowUpRight : t.kind === "transfer" ? ArrowLeftRight : Repeat;
  const party = t.client_name || t.vendor_name;
  const sub = [
    t.kind !== "expense" && t.kind !== "income" ? kindLabel(tr, t.kind) : t.category_name,
    t.event_name,
    party,
    t.payment_method && tr(`method.${t.payment_method}`),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex items-center hover:bg-card-soft">
      <Link
        href={href ?? `/transactions?open=${t.id}`}
        scroll={false}
        className={cn("flex min-w-0 flex-1 items-center gap-4 px-6 py-3.5", t.status === "reversed" && "opacity-55")}
      >
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl",
            dir === "in" ? "bg-pos-soft text-pos" : dir === "out" ? "bg-black/[0.05] text-ink-2 dark:bg-white/10" : "bg-brand-soft text-brand",
          )}
        >
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn("truncate text-[15.5px] font-semibold", t.status === "reversed" && "line-through")}>{txnTitle(t, tr)}</span>
            {t.status === "draft" && <Badge tone="warn">{tr("common.draft")}</Badge>}
            {t.status === "reversed" && <Badge>{tr("txn.undone")}</Badge>}
            {t.outstanding_paise != null && t.outstanding_paise > 0 && (
              <Badge tone={t.kind === "expense" ? "neg" : "brand"}>
                {fmt(tr(t.kind === "expense" ? "txn.toPayBadge" : "txn.toReceiveBadge"), { amt: formatINR(t.outstanding_paise) })}
              </Badge>
            )}
          </div>
          <div className="truncate text-[13.5px] text-muted">{sub}</div>
        </div>
        <div className="text-right">
          <div className={cn("text-[16px] font-bold num", dir === "in" && "text-pos")}>
            {dir === "in" ? "+" : dir === "out" ? "−" : ""}
            {formatINR(t.amount_paise)}
          </div>
          <div className="font-mono text-[12px] text-muted">{formatDate(t.txn_date)}</div>
        </div>
      </Link>
      {onDelete && t.status === "draft" && (
        <button
          type="button"
          onClick={() => onDelete(t)}
          className="-ml-3 mr-3 rounded-lg p-2 text-muted hover:bg-neg-soft hover:text-neg"
          aria-label={tr("det.deleteDraft")}
          title={tr("det.deleteDraft")}
        >
          <Trash2 className="size-[18px]" />
        </button>
      )}
    </li>
  );
}
