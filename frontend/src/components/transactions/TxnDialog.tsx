"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { api, ApiError, newIdempotencyKey } from "@/lib/api";
import { cn, formatDate, formatINR, todayISO, titleCase } from "@/lib/format";
import { useInvalidateFinancials, useLookups } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { PAYMENT_METHODS, type PaymentMethod, type Txn, type TxnInput, type TxnKind } from "@/lib/types";
import { Badge, Button, Dialog, Field, Input, MoneyInput, Pills, Segmented, Select, Textarea, useToast } from "@/components/ui";

export type TxnPreset = Partial<Pick<TxnInput, "event_id" | "client_id" | "vendor_id" | "amount_paise" | "category_id">>;

const KIND_TITLES: Record<TxnKind, string> = {
  expense: "Add expense",
  income: "Record income",
  payment_in: "Payment received",
  payment_out: "Pay a vendor",
  transfer: "Move money between accounts",
  refund_out: "Refund to a client",
  refund_in: "Refund from a vendor",
  advance_adjust_in: "Use a client's advance",
  advance_adjust_out: "Use an advance given to a vendor",
  opening_balance: "Opening balance",
};

const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank",
  cheque: "Cheque",
  card: "Card",
  other: "Other",
};

type Settle = "full" | "part" | "none";

interface FormState {
  kind: TxnKind;
  amount: number | null;
  date: string;
  category_id: string;
  event_id: string;
  client_id: string;
  vendor_id: string;
  settle: Settle;
  paid: number | null;
  method: PaymentMethod;
  money_account_id: string;
  to_money_account_id: string;
  description: string;
  notes: string;
  due_date: string;
  tax: number | null;
  invoice_number: string;
  reference: string;
  alloc: Record<string, number>;
}

function blank(kind: TxnKind, preset?: TxnPreset): FormState {
  return {
    kind,
    amount: preset?.amount_paise ?? null,
    date: todayISO(),
    category_id: preset?.category_id ?? "",
    event_id: preset?.event_id ?? "",
    client_id: preset?.client_id ?? "",
    vendor_id: preset?.vendor_id ?? "",
    settle: "full",
    paid: null,
    method: "upi",
    money_account_id: "",
    to_money_account_id: "",
    description: "",
    notes: "",
    due_date: "",
    tax: null,
    invoice_number: "",
    reference: "",
    alloc: {},
  };
}

function fromTxn(t: Txn): FormState {
  const settle: Settle =
    t.upfront_paid_paise >= t.amount_paise ? "full" : t.upfront_paid_paise === 0 ? "none" : "part";
  return {
    kind: t.kind,
    amount: t.amount_paise,
    date: t.txn_date,
    category_id: t.category_id ?? "",
    event_id: t.event_id ?? "",
    client_id: t.client_id ?? "",
    vendor_id: t.vendor_id ?? "",
    settle,
    paid: settle === "part" ? t.upfront_paid_paise : null,
    method: t.payment_method ?? "upi",
    money_account_id: t.money_account_id ?? "",
    to_money_account_id: t.to_money_account_id ?? "",
    description: t.description ?? "",
    notes: t.notes ?? "",
    due_date: t.due_date ?? "",
    tax: t.tax_paise || null,
    invoice_number: t.invoice_number ?? "",
    reference: t.reference ?? "",
    alloc: Object.fromEntries(t.allocations.filter((a) => a.payment_txn_id === t.id).map((a) => [a.target_txn_id, a.amount_paise])),
  };
}

export function TxnDialog({
  open,
  onOpenChange,
  initialKind = "expense",
  preset,
  editing,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  initialKind?: TxnKind;
  preset?: TxnPreset;
  /** a draft to edit, or a confirmed entry to correct */
  editing?: Txn | null;
}) {
  const { advanced } = useSession();
  const L = useLookups();
  const toast = useToast();
  const invalidate = useInvalidateFinancials();
  const [f, setF] = useState<FormState>(() => (editing ? fromTxn(editing) : blank(initialKind, preset)));
  const [idem] = useState(newIdempotencyKey);
  const [more, setMore] = useState(!!editing && !!(editing.notes || editing.tax_paise || editing.invoice_number));
  // Bills ticked by hand; until then allocation is computed (oldest bill first).
  const [manualAlloc, setManualAlloc] = useState<Record<string, number> | null>(() =>
    editing ? fromTxn(editing).alloc : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const correcting = editing?.status === "confirmed";

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }));
  const k = f.kind;
  const isBill = k === "expense" || k === "income";
  const isPayment = k === "payment_in" || k === "payment_out" || k === "advance_adjust_in" || k === "advance_adjust_out";
  const usesClient = k === "income" || k === "payment_in" || k === "refund_out" || k === "advance_adjust_in";
  const usesVendor = k === "expense" || k === "payment_out" || k === "refund_in" || k === "advance_adjust_out";
  const movesMoney =
    (isBill && f.settle !== "none") ||
    k === "payment_in" ||
    k === "payment_out" ||
    k === "refund_in" ||
    k === "refund_out" ||
    k === "opening_balance";

  const billsQ = useQuery({
    queryKey: ["bills", k, f.client_id, f.vendor_id],
    queryFn: () =>
      api.openBills(
        usesClient ? { kind: "income", client_id: f.client_id } : { kind: "expense", vendor_id: f.vendor_id },
      ),
    enabled: open && isPayment && !!(usesClient ? f.client_id : f.vendor_id),
  });
  const bills = (billsQ.data ?? []).filter((b) => b.id !== editing?.id);

  const alloc = useMemo(() => {
    if (manualAlloc) return manualAlloc;
    let left = f.amount ?? 0;
    const next: Record<string, number> = {};
    for (const b of bills) {
      if (left <= 0) break;
      const take = Math.min(left, b.outstanding_paise ?? 0);
      if (take > 0) next[b.id] = take;
      left -= take;
    }
    return next;
  }, [manualAlloc, bills, f.amount]);
  const allocTotal = Object.values(alloc).reduce((a, b) => a + (b || 0), 0);

  const accountsForMethod = useMemo(() => {
    const sub = f.method === "cash" ? "cash" : "bank";
    return L.moneyAccounts.filter((a) => a.subtype === sub);
  }, [L.moneyAccounts, f.method]);

  const cats = k === "income" ? L.incomeCategories : L.expenseCategories;

  function build(status: "draft" | "confirmed"): TxnInput | string {
    if (!f.amount || f.amount <= 0) return "Enter the amount";
    const body: TxnInput = {
      kind: k,
      status,
      amount_paise: f.amount,
      txn_date: f.date || null,
      event_id: f.event_id || null,
      description: f.description.trim() || null,
      notes: f.notes.trim() || null,
      reference: f.reference.trim() || null,
    };
    if (isBill) {
      body.category_id = f.category_id || null;
      body.tax_paise = f.tax ?? 0;
      body.invoice_number = f.invoice_number.trim() || null;
      body.due_date = f.due_date || null;
      body.upfront_paid_paise = f.settle === "full" ? f.amount : f.settle === "none" ? 0 : (f.paid ?? 0);
      if (f.settle === "part" && (!f.paid || f.paid >= f.amount)) return "Enter how much was paid now (less than the total)";
    }
    if (usesClient) body.client_id = f.client_id || null;
    if (usesVendor) body.vendor_id = f.vendor_id || null;
    if (movesMoney) {
      body.payment_method = k === "opening_balance" ? null : f.method;
      body.money_account_id = f.money_account_id || (k === "opening_balance" ? null : null);
    }
    if (k === "opening_balance" && !f.money_account_id) return "Choose the cash or bank account";
    if (k === "transfer") {
      if (!f.money_account_id || !f.to_money_account_id) return "Choose both accounts";
      body.money_account_id = f.money_account_id;
      body.to_money_account_id = f.to_money_account_id;
    }
    if (isPayment) {
      body.allocations = Object.entries(alloc)
        .filter(([, v]) => v > 0)
        .map(([target_txn_id, amount_paise]) => ({ target_txn_id, amount_paise }));
      if (allocTotal > f.amount) return "Bills ticked add up to more than the amount";
      if ((k === "advance_adjust_in" || k === "advance_adjust_out") && allocTotal !== f.amount)
        return "Tick bills adding up to exactly this amount";
    }
    return body;
  }

  const save = useMutation({
    mutationFn: async (status: "draft" | "confirmed") => {
      const body = build(status);
      if (typeof body === "string") throw new ApiError(422, "client", body);
      if (correcting && editing) {
        if (reason.trim().length < 2) throw new ApiError(422, "client", "Say briefly why you are correcting this");
        return api.correctTransaction(editing.id, reason.trim(), { ...body, status: "confirmed" });
      }
      if (editing) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { kind: _k, status: _s, ...patchBody } = body;
        const t = await api.patchTransaction(editing.id, patchBody);
        return status === "confirmed" ? api.confirmTransaction(t.id) : t;
      }
      return api.createTransaction(body, `${idem}:${status}`);
    },
    onSuccess: async (t) => {
      await invalidate();
      const what = KIND_TITLES[t.kind].replace(/^(Add|Record) /, "");
      toast(
        t.status === "draft"
          ? `Saved as draft — ${formatINR(t.amount_paise)}`
          : `${titleCase(what)} of ${formatINR(t.amount_paise)} saved`,
      );
      if (t.possible_duplicates?.length) toast("Heads up: a similar entry already exists. Check Transactions.", "neutral");
      onOpenChange(false);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not save"),
  });

  const kindOptions: { value: TxnKind; label: string }[] = [
    { value: "expense", label: "Expense" },
    { value: "income", label: "Income" },
    { value: "payment_in", label: "Payment received" },
    { value: "payment_out", label: "Pay vendor" },
    { value: "transfer", label: "Transfer" },
    ...(advanced
      ? ([
          { value: "refund_out", label: "Refund to client" },
          { value: "refund_in", label: "Refund from vendor" },
          { value: "advance_adjust_in", label: "Use client advance" },
          { value: "advance_adjust_out", label: "Use vendor advance" },
          { value: "opening_balance", label: "Opening balance" },
        ] as { value: TxnKind; label: string }[])
      : []),
  ];

  const title = correcting ? "Correct this entry" : editing ? "Finish draft" : KIND_TITLES[k];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={
        correcting
          ? "The original stays in history, marked as corrected. A new entry replaces it."
          : k === "payment_in"
            ? "Money a client gave you. Anything not set against a bill is kept as their advance."
            : k === "payment_out"
              ? "Money you gave a vendor. Anything not set against a bill is kept as an advance."
              : undefined
      }
      wide={isPayment}
      footer={
        <>
          {!correcting && (
            <Button variant="secondary" loading={save.isPending && save.variables === "draft"} onClick={() => { setError(null); save.mutate("draft"); }}>
              Save as draft
            </Button>
          )}
          <Button loading={save.isPending && save.variables === "confirmed"} onClick={() => { setError(null); save.mutate("confirmed"); }}>
            {correcting ? "Save correction" : "Save"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {!editing && (
          <Pills
            value={k}
            onChange={(v) => {
              setManualAlloc(null);
              setF((p) => ({ ...blank(v, preset), amount: p.amount, date: p.date, event_id: p.event_id }));
            }}
            options={kindOptions}
          />
        )}

        <Field label="Amount" required>
          <MoneyInput value={f.amount} onChange={(v) => set("amount", v)} autoFocus large />
        </Field>

        {isBill && (
          <Field label="Category" required>
            <div className="flex flex-wrap gap-2">
              {cats.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => set("category_id", c.id)}
                  className={cn(
                    "rounded-full border px-3.5 py-1.5 text-[14px] font-medium transition-colors",
                    f.category_id === c.id ? "border-brand bg-brand text-white" : "border-line-strong bg-card hover:bg-card-soft",
                  )}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </Field>
        )}

        {(usesClient || usesVendor) && (
          <Field
            label={usesClient ? "Client" : "Vendor"}
            required={isPayment || k.startsWith("refund") || (isBill && f.settle !== "full")}
            hint={isBill && f.settle === "full" ? "Optional when paid in full" : undefined}
          >
            <Select
              value={usesClient ? f.client_id : f.vendor_id}
              onChange={(e) => {
                setManualAlloc(null);
                if (usesClient) set("client_id", e.target.value);
                else set("vendor_id", e.target.value);
              }}
            >
              <option value="">{usesClient ? "Choose client…" : "Choose vendor…"}</option>
              {(usesClient ? L.clients : L.vendors).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {k !== "transfer" && k !== "opening_balance" && (
          <Field label="Event" hint="Which event is this for? Leave empty for general business costs.">
            <Select value={f.event_id} onChange={(e) => set("event_id", e.target.value)}>
              <option value="">No event (general)</option>
              {L.events
                .filter((e) => e.status !== "cancelled")
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                    {e.start_date ? ` · ${formatDate(e.start_date)}` : ""}
                  </option>
                ))}
            </Select>
          </Field>
        )}

        {isBill && (
          <Field label={k === "expense" ? "Paid?" : "Received?"}>
            <Segmented
              value={f.settle}
              onChange={(v) => set("settle", v)}
              options={[
                { value: "full", label: k === "expense" ? "Paid fully" : "Received fully" },
                { value: "part", label: k === "expense" ? "Paid part" : "Received part" },
                { value: "none", label: k === "expense" ? "Not paid yet" : "Not received yet" },
              ]}
            />
            {f.settle === "part" && (
              <div className="mt-3">
                <MoneyInput value={f.paid} onChange={(v) => set("paid", v)} placeholder={k === "expense" ? "Amount paid now" : "Amount received now"} />
                {f.amount && f.paid != null && f.paid < f.amount && (
                  <div className="mt-1 text-[13px] text-muted num">
                    {formatINR(f.amount - f.paid)} {k === "expense" ? "still to pay" : "still to receive"}
                  </div>
                )}
              </div>
            )}
          </Field>
        )}

        {k === "transfer" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From" required>
              <Select value={f.money_account_id} onChange={(e) => set("money_account_id", e.target.value)}>
                <option value="">Choose…</option>
                {L.moneyAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="To" required>
              <Select value={f.to_money_account_id} onChange={(e) => set("to_money_account_id", e.target.value)}>
                <option value="">Choose…</option>
                {L.moneyAccounts.filter((a) => a.id !== f.money_account_id).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            </Field>
          </div>
        )}

        {k === "opening_balance" && (
          <Field label="Account" required>
            <Select value={f.money_account_id} onChange={(e) => set("money_account_id", e.target.value)}>
              <option value="">Choose…</option>
              {L.moneyAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </Field>
        )}

        {movesMoney && k !== "opening_balance" && (
          <Field label="How?">
            <div className="flex flex-wrap gap-2">
              {PAYMENT_METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setF((p) => ({ ...p, method: m, money_account_id: "" }))}
                  className={cn(
                    "rounded-full border px-3.5 py-1.5 text-[14px] font-medium",
                    f.method === m ? "border-ink bg-ink text-card" : "border-line-strong bg-card hover:bg-card-soft",
                  )}
                >
                  {METHOD_LABEL[m]}
                </button>
              ))}
            </div>
            {accountsForMethod.length > 1 && (
              <Select className="mt-3" value={f.money_account_id} onChange={(e) => set("money_account_id", e.target.value)}>
                <option value="">{f.method === "cash" ? "Cash in Hand" : "Main bank account"} (default)</option>
                {accountsForMethod.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            )}
          </Field>
        )}

        {isPayment && (usesClient ? f.client_id : f.vendor_id) && (
          <div className="rounded-2xl border border-line bg-card-soft p-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-[14px] font-semibold">
                {usesClient ? "Set against their unpaid bills" : "Set against unpaid vendor bills"}
              </div>
              <div className="text-[13px] text-muted num">
                {formatINR(allocTotal)} of {formatINR(f.amount ?? 0)}
              </div>
            </div>
            {billsQ.isLoading ? (
              <div className="text-[14px] text-muted">Loading bills…</div>
            ) : bills.length === 0 ? (
              <div className="text-[14px] text-muted">
                No unpaid bills.{" "}
                {k.startsWith("payment") && "The full amount will be kept as an advance."}
              </div>
            ) : (
              <div className="divide-y divide-line">
                {bills.map((b) => {
                  const checked = (alloc[b.id] ?? 0) > 0;
                  return (
                    <label key={b.id} className="flex items-center gap-3 py-2.5">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--brand)]"
                        checked={checked}
                        onChange={(e) => {
                          const left = (f.amount ?? 0) - allocTotal;
                          setManualAlloc({
                            ...alloc,
                            [b.id]: e.target.checked ? Math.max(0, Math.min(b.outstanding_paise ?? 0, left)) : 0,
                          });
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14.5px] font-medium">
                          {b.description || b.category_name} {b.event_name && <span className="text-muted">· {b.event_name}</span>}
                        </div>
                        <div className="text-[13px] text-muted">
                          {formatDate(b.txn_date)} · due <span className="num">{formatINR(b.outstanding_paise)}</span>
                        </div>
                      </div>
                      {checked && <span className="text-[14px] font-semibold num">{formatINR(alloc[b.id])}</span>}
                    </label>
                  );
                })}
              </div>
            )}
            {k.startsWith("payment") && f.amount != null && f.amount - allocTotal > 0 && (
              <div className="mt-2 text-[13px] text-muted">
                <Badge tone="brand">Advance</Badge> <span className="num">{formatINR(f.amount - allocTotal)}</span> will be kept as an advance —
                not counted as {usesClient ? "income" : "expense"}.
              </div>
            )}
          </div>
        )}

        <Field label="Date">
          <Input type="date" value={f.date} max="2100-12-31" onChange={(e) => set("date", e.target.value)} />
        </Field>

        <Field label="What was it for?" hint="A few words you'll recognise later">
          <Input
            value={f.description}
            maxLength={300}
            placeholder={k === "expense" ? "e.g. Mandap flowers" : k === "income" ? "e.g. Final bill" : "e.g. 2nd instalment"}
            onChange={(e) => set("description", e.target.value)}
          />
        </Field>

        <button type="button" onClick={() => setMore((m) => !m)} className="flex items-center gap-1 text-[14px] font-semibold text-brand">
          <ChevronDown className={cn("size-4 transition-transform", more && "rotate-180")} />
          More details
        </button>
        {more && (
          <div className="grid gap-4 sm:grid-cols-2">
            {isBill && (
              <>
                <Field label="GST / tax included" hint="Part of the amount above">
                  <MoneyInput value={f.tax} onChange={(v) => set("tax", v)} />
                </Field>
                <Field label="Bill / invoice no.">
                  <Input value={f.invoice_number} maxLength={50} onChange={(e) => set("invoice_number", e.target.value)} />
                </Field>
                {f.settle !== "full" && (
                  <Field label={k === "expense" ? "Pay by" : "Due by"}>
                    <Input type="date" value={f.due_date} onChange={(e) => set("due_date", e.target.value)} />
                  </Field>
                )}
              </>
            )}
            <Field label="Reference (UTR / cheque no.)">
              <Input value={f.reference} maxLength={100} onChange={(e) => set("reference", e.target.value)} />
            </Field>
            <Field label="Notes" className="sm:col-span-2">
              <Textarea value={f.notes} onChange={(e) => set("notes", e.target.value)} />
            </Field>
          </div>
        )}

        {correcting && (
          <Field label="Why are you correcting it?" required>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. it was 55,000 not 50,000" />
          </Field>
        )}

        {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
      </div>
    </Dialog>
  );
}
