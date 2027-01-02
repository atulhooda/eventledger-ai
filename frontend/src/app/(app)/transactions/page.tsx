"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, ScanLine, Search, Trash2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { downloadCSV, rupees } from "@/lib/csv";
import { fmt } from "@/i18n/dict";
import { formatDate, formatINR } from "@/lib/format";
import { useInvalidateFinancials, useLookups } from "@/lib/queries";
import { recordIdParam } from "@/lib/routes";
import { useCan, useSession } from "@/lib/session";
import type { Txn, TxnKind } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import { Button, Card, Dialog, EmptyState, ErrorState, Input, PageHeader, Pills, Select, Skeleton, useToast } from "@/components/ui";
import { KIND_LABEL, TxnRow } from "@/components/transactions/TxnRow";
import { TxnDetail } from "@/components/transactions/TxnDetail";
import { ReceiptScanDialog } from "@/components/assistant/ReceiptScan";

type Tab = "all" | "out" | "in" | "payments" | "transfer" | "draft";
const TAB_KINDS: Record<Tab, TxnKind[] | undefined> = {
  all: undefined,
  out: ["expense"],
  in: ["income"],
  payments: ["payment_in", "payment_out", "refund_in", "refund_out", "advance_adjust_in", "advance_adjust_out"],
  transfer: ["transfer", "opening_balance"],
  draft: undefined,
};
const PAGE = 50;
/** URL `tab` values (used by links and the assistant's navigate tool) → page tabs. */
const URL_TAB: Record<string, Tab> = {
  all: "all",
  expenses: "out",
  out: "out",
  income: "in",
  in: "in",
  payments: "payments",
  transfers: "transfer",
  transfer: "transfer",
  draft: "draft",
};

function TransactionsInner() {
  const { t, orgId } = useSession();
  const can = useCan();
  const [scan, setScan] = useState(false);
  const entry = useEntry();
  const L = useLookups();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [tab, setTab] = useState<Tab>(URL_TAB[params.get("tab") ?? ""] ?? "all");
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [q, setQ] = useState(params.get("q") ?? "");
  const [eventId, setEventId] = useState(params.get("event_id") ?? "");
  const [categoryId, setCategoryId] = useState(params.get("category_id") ?? "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit, setLimit] = useState(PAGE);
  // ?open= comes from the address, which anyone can craft: only a record id (a UUID) is opened.
  const openId = recordIdParam(params, "open");
  const toast = useToast();
  const invalidate = useInvalidateFinancials();
  /** Drafts waiting for the user to confirm their deletion. */
  const [toDelete, setToDelete] = useState<Txn[] | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setQ(search), 300);
    return () => clearTimeout(id);
  }, [search]);

  const query = {
    kind: TAB_KINDS[tab],
    status: tab === "draft" ? "draft" : undefined,
    q: q || undefined,
    event_id: eventId || undefined,
    category_id: categoryId || undefined,
    date_from: from || undefined,
    date_to: to || undefined,
  };
  const list = useQuery({
    queryKey: ["transactions", orgId, query, limit],
    queryFn: () => api.transactions({ ...query, limit }),
    placeholderData: (p) => p,
  });

  async function exportCSV() {
    const all = await api.transactions({ ...query, limit: 500 });
    downloadCSV(
      `transactions-${new Date().toISOString().slice(0, 10)}`,
      ["Date", "Type", "Status", "Description", "Category", "Event", "Client", "Vendor", "Method", "Amount (₹)", "Tax (₹)", "Outstanding (₹)", "Reference"],
      all.items.map((x) => [
        x.txn_date,
        KIND_LABEL[x.kind],
        x.status,
        x.description,
        x.category_name,
        x.event_name,
        x.client_name,
        x.vendor_name,
        x.payment_method,
        rupees(x.amount_paise),
        rupees(x.tax_paise),
        rupees(x.outstanding_paise),
        x.reference,
      ]),
    );
  }

  const del = useMutation({
    mutationFn: async (drafts: Txn[]) => {
      let done = 0;
      try {
        for (const d of drafts) {
          await api.deleteTransaction(d.id);
          done += 1;
        }
      } finally {
        if (done) await invalidate();
      }
      return done;
    },
    onSuccess: (n) => {
      toast(n === 1 ? t("det.draftDeleted") : fmt(t("txns.draftsDeleted"), { n }));
      setToDelete(null);
    },
    onError: (e) => toast(e instanceof Error ? e.message : t("common.couldNotDelete"), "neg"),
  });

  async function deleteAllDrafts() {
    const all = await api.transactions({ ...query, status: "draft", limit: 500 });
    setToDelete(all.items.filter((x) => x.status === "draft"));
  }

  const close = () => {
    const p = new URLSearchParams(params.toString());
    p.delete("open");
    router.replace(`${path}${p.toString() ? `?${p}` : ""}`, { scroll: false });
  };

  return (
    <div>
      <PageHeader
        eyebrow={t("nav.transactions")}
        title={t("page.transactions.title")}
        sub={t("page.transactions.sub")}
        actions={
          <>
            <Button variant="secondary" onClick={() => void exportCSV()}>
              <Download className="size-4" /> {t("action.export")}
            </Button>
            {can.writeTxn && (
              <Button variant="secondary" onClick={() => setScan(true)}>
                <ScanLine className="size-4" /> {t("att.scan")}
              </Button>
            )}
            <Button onClick={() => entry.openTxn("expense")}>+ {t("action.addExpense")}</Button>
            {scan && <ReceiptScanDialog open={scan} onOpenChange={setScan} />}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input
            className="pl-10"
            placeholder={t("txns.search")}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(PAGE);
            }}
          />
        </div>
        <Pills
          value={tab}
          onChange={(v) => {
            setTab(v);
            setLimit(PAGE);
          }}
          options={[
            { value: "all", label: t("action.all") },
            { value: "out", label: t("money.expenses") },
            { value: "in", label: t("rep.income") },
            { value: "payments", label: t("txns.tab.payments") },
            { value: "transfer", label: t("txns.tab.transfers") },
            { value: "draft", label: t("txns.tab.drafts") },
          ]}
        />
      </div>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Select className="h-9 w-52" value={eventId} onChange={(e) => setEventId(e.target.value)} aria-label={t("common.event")}>
          <option value="">{t("common.allEvents")}</option>
          {L.events.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </Select>
        <Select className="h-9 w-48" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label={t("common.category")}>
          <option value="">{t("txns.allCategories")}</option>
          {L.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({t(`kind.${c.kind}`)})
            </option>
          ))}
        </Select>
        <Input type="date" className="h-9 w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t("common.from")} />
        <span className="text-muted">→</span>
        <Input type="date" className="h-9 w-40" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label={t("common.to")} />
        {(eventId || categoryId || from || to) && (
          <button className="text-[14px] font-semibold text-brand" onClick={() => { setEventId(""); setCategoryId(""); setFrom(""); setTo(""); }}>
            {t("txns.clearFilters")}
          </button>
        )}
      </div>

      {list.isError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isLoading && <Skeleton className="h-96" />}
      {list.data && (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line bg-card-soft px-6 py-3 font-mono text-[11.5px] uppercase tracking-[0.2em] text-muted">
            <span>{fmt(t("txns.entries"), { n: list.data.total })}</span>
            <span className="flex items-center gap-4">
              {tab === "draft" && can.writeTxn && list.data.total > 0 && (
                <button
                  type="button"
                  className="flex items-center gap-1.5 font-sans text-[13px] font-semibold normal-case tracking-normal text-neg hover:underline"
                  onClick={() => void deleteAllDrafts()}
                >
                  <Trash2 className="size-3.5" /> {t("txns.deleteAllDrafts")}
                </button>
              )}
              <span className="num">{fmt(t("txns.total"), { amt: formatINR(list.data.sum_paise) })}</span>
            </span>
          </div>
          {list.data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title={q || eventId || categoryId || from || to || tab !== "all" ? t("txns.noMatch") : t("common.noEntriesYet")}
                sub={t("txns.emptySub")}
                action={<Button onClick={() => entry.openTxn("expense")}>{t("action.addExpense")}</Button>}
              />
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {list.data.items.map((x) => (
                <TxnRow
                  key={x.id}
                  t={x}
                  href={`${path}?${new URLSearchParams({ ...Object.fromEntries(params), open: x.id })}`}
                  onDelete={can.writeTxn ? (d) => setToDelete([d]) : undefined}
                />
              ))}
            </ul>
          )}
          {list.data.total > list.data.items.length && (
            <div className="border-t border-line p-4 text-center">
              <Button variant="secondary" loading={list.isFetching} onClick={() => setLimit((l) => l + PAGE)}>
                {t("txns.showMore")}
              </Button>
            </div>
          )}
        </Card>
      )}
      <TxnDetail id={openId} onClose={close} />
      <Dialog
        open={toDelete != null}
        onOpenChange={(o) => !o && !del.isPending && setToDelete(null)}
        title={toDelete?.length === 1 ? t("det.deleteDraft") : fmt(t("txns.deleteDraftsTitle"), { n: toDelete?.length ?? 0 })}
        description={t("txns.deleteDraftsSub")}
        footer={
          <>
            <Button variant="ghost" disabled={del.isPending} onClick={() => setToDelete(null)}>
              {t("action.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={del.isPending}
              disabled={!toDelete?.length}
              onClick={() => toDelete && del.mutate(toDelete)}
            >
              <Trash2 className="size-4" /> {t("action.delete")}
            </Button>
          </>
        }
      >
        {toDelete && toDelete.length > 0 ? (
          <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-xl border border-line text-[14px]">
            {toDelete.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="min-w-0 truncate">
                  {d.description || d.category_name || d.kind} <span className="text-muted">· {formatDate(d.txn_date)}</span>
                </span>
                <span className="num font-semibold">{formatINR(d.amount_paise)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[14px] text-muted">{t("txns.noMatch")}</p>
        )}
      </Dialog>
    </div>
  );
}

export default function TransactionsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Keyed />
    </Suspense>
  );
}

/** A new filter URL (e.g. from the assistant) starts the page fresh with those filters.
 *  Opening or closing a transaction (`open`) keeps the current state. */
function Keyed() {
  const params = useSearchParams();
  const p = new URLSearchParams(params.toString());
  p.delete("open");
  return <TransactionsInner key={p.toString()} />;
}
