"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { downloadCSV, rupees } from "@/lib/csv";
import { formatINR, titleCase } from "@/lib/format";
import { useLookups } from "@/lib/queries";
import { useSession } from "@/lib/session";
import type { TxnKind } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import { Button, Card, EmptyState, ErrorState, Input, PageHeader, Pills, Select, Skeleton } from "@/components/ui";
import { KIND_LABEL, TxnRow } from "@/components/transactions/TxnRow";
import { TxnDetail } from "@/components/transactions/TxnDetail";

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

function TransactionsInner() {
  const { t, orgId } = useSession();
  const entry = useEntry();
  const L = useLookups();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [eventId, setEventId] = useState(params.get("event_id") ?? "");
  const [categoryId, setCategoryId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const openId = params.get("open");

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
            <Button onClick={() => entry.openTxn("expense")}>+ {t("action.addExpense")}</Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input
            className="pl-10"
            placeholder="Search vendor, client, event, note…"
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
            { value: "in", label: "Income" },
            { value: "payments", label: "Payments" },
            { value: "transfer", label: "Transfers" },
            { value: "draft", label: "Drafts" },
          ]}
        />
      </div>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Select className="h-9 w-52" value={eventId} onChange={(e) => setEventId(e.target.value)} aria-label="Event">
          <option value="">All events</option>
          {L.events.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </Select>
        <Select className="h-9 w-48" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {L.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({titleCase(c.kind)})
            </option>
          ))}
        </Select>
        <Input type="date" className="h-9 w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
        <span className="text-muted">→</span>
        <Input type="date" className="h-9 w-40" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        {(eventId || categoryId || from || to) && (
          <button className="text-[14px] font-semibold text-brand" onClick={() => { setEventId(""); setCategoryId(""); setFrom(""); setTo(""); }}>
            Clear filters
          </button>
        )}
      </div>

      {list.isError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isLoading && <Skeleton className="h-96" />}
      {list.data && (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line bg-card-soft px-6 py-3 font-mono text-[11.5px] uppercase tracking-[0.2em] text-muted">
            <span>{list.data.total} entries</span>
            <span className="num">Total {formatINR(list.data.sum_paise)}</span>
          </div>
          {list.data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title={q || eventId || categoryId || from || to || tab !== "all" ? "No entries match" : "No entries yet"}
                sub="Record an expense, income or payment — it takes a few seconds."
                action={<Button onClick={() => entry.openTxn("expense")}>{t("action.addExpense")}</Button>}
              />
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {list.data.items.map((x) => (
                <TxnRow key={x.id} t={x} href={`${path}?${new URLSearchParams({ ...Object.fromEntries(params), open: x.id })}`} />
              ))}
            </ul>
          )}
          {list.data.total > list.data.items.length && (
            <div className="border-t border-line p-4 text-center">
              <Button variant="secondary" loading={list.isFetching} onClick={() => setLimit((l) => l + PAGE)}>
                Show more
              </Button>
            </div>
          )}
        </Card>
      )}
      <TxnDetail id={openId} onClose={close} />
    </div>
  );
}

export default function TransactionsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <TransactionsInner />
    </Suspense>
  );
}
