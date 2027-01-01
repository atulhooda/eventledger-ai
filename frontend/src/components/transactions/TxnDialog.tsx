"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, Paperclip } from "lucide-react";
import { useMemo, useState } from "react";
import { api, ApiError, newIdempotencyKey } from "@/lib/api";
import { fmt } from "@/i18n/dict";
import { cn, formatDate, formatINR, todayISO } from "@/lib/format";
import { useInvalidateFinancials, useLookups } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { PAYMENT_METHODS, type PaymentMethod, type Txn, type TxnInput, type TxnKind } from "@/lib/types";
import { Badge, Button, Dialog, Field, Input, MoneyInput, Pills, Segmented, Select, Textarea, useToast } from "@/components/ui";

export type TxnPreset = Partial<Pick<TxnInput, "event_id" | "client_id" | "vendor_id" | "amount_paise" | "category_id">>;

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
  const { advanced, t: tr } = useSession();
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
  const [file, setFile] = useState<File | null>(null);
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
    if (!f.amount || f.amount <= 0) return tr("txn.enterAmount");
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
      if (f.settle === "part" && (!f.paid || f.paid >= f.amount)) return tr("txn.enterPaidNow");
    }
    if (usesClient) body.client_id = f.client_id || null;
    if (usesVendor) body.vendor_id = f.vendor_id || null;
    if (movesMoney) {
      body.payment_method = k === "opening_balance" ? null : f.method;
      body.money_account_id = f.money_account_id || (k === "opening_balance" ? null : null);
    }
    if (k === "opening_balance" && !f.money_account_id) return tr("txn.chooseAccount");
    if (k === "transfer") {
      if (!f.money_account_id || !f.to_money_account_id) return tr("txn.chooseBoth");
      body.money_account_id = f.money_account_id;
      body.to_money_account_id = f.to_money_account_id;
    }
    if (isPayment) {
      body.allocations = Object.entries(alloc)
        .filter(([, v]) => v > 0)
        .map(([target_txn_id, amount_paise]) => ({ target_txn_id, amount_paise }));
      if (allocTotal > f.amount) return tr("txn.allocOver");
      if ((k === "advance_adjust_in" || k === "advance_adjust_out") && allocTotal !== f.amount)
        return tr("txn.allocExact");
    }
    return body;
  }

  const save = useMutation({
    mutationFn: async (status: "draft" | "confirmed") => {
      const body = build(status);
      if (typeof body === "string") throw new ApiError(422, "client", body);
      if (correcting && editing) {
        if (reason.trim().length < 2) throw new ApiError(422, "client", tr("txn.reasonRequired"));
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
      if (file) {
        try {
          await api.attachToTxn(t.id, file);
        } catch (e) {
          toast(fmt(tr("att.failed"), { msg: e instanceof Error ? e.message : "" }), "neg");
        }
      }
      await invalidate();
      toast(
        t.status === "draft"
          ? fmt(tr("txn.savedDraft"), { amt: formatINR(t.amount_paise) })
          : fmt(tr("txn.saved"), { what: tr(`kind.${t.kind}`), amt: formatINR(t.amount_paise) }),
      );
      if (t.possible_duplicates?.length) toast(tr("txn.dupWarning"), "neutral");
      onOpenChange(false);
    },
    onError: (e) => setError(e instanceof Error ? e.message : tr("common.couldNotSave")),
  });

  const kindOptions: { value: TxnKind; label: string }[] = [
    { value: "expense", label: tr("kind.expense") },
    { value: "income", label: tr("kind.income") },
    { value: "payment_in", label: tr("kind.payment_in") },
    { value: "payment_out", label: tr("action.makePayment") },
    { value: "transfer", label: tr("kind.transfer") },
    ...(advanced
      ? ([
          { value: "refund_out", label: tr("kind.refund_out") },
          { value: "refund_in", label: tr("kind.refund_in") },
          { value: "advance_adjust_in", label: tr("txn.useClientAdvance") },
          { value: "advance_adjust_out", label: tr("txn.useVendorAdvance") },
          { value: "opening_balance", label: tr("kind.opening_balance") },
        ] as { value: TxnKind; label: string }[])
      : []),
  ];

  const title = correcting ? tr("txn.correctTitle") : editing ? tr("txn.finishDraft") : tr(`kindTitle.${k}`);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={
        correcting
          ? tr("txn.correctDesc")
          : k === "payment_in"
            ? tr("txn.descPaymentIn")
            : k === "payment_out"
              ? tr("txn.descPaymentOut")
              : undefined
      }
      wide={isPayment}
      footer={
        <>
          {!correcting && (
            <Button variant="secondary" loading={save.isPending && save.variables === "draft"} onClick={() => { setError(null); save.mutate("draft"); }}>
              {tr("action.saveDraft")}
            </Button>
          )}
          <Button loading={save.isPending && save.variables === "confirmed"} onClick={() => { setError(null); save.mutate("confirmed"); }}>
            {correcting ? tr("txn.saveCorrection") : tr("action.save")}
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

        <Field label={tr("common.amount")} required>
          <MoneyInput value={f.amount} onChange={(v) => set("amount", v)} autoFocus large />
        </Field>

        {isBill && (
          <Field label={tr("common.category")} required>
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
            label={usesClient ? tr("common.client") : tr("common.vendor")}
            required={isPayment || k.startsWith("refund") || (isBill && f.settle !== "full")}
            hint={isBill && f.settle === "full" ? tr("txn.optionalPaidFull") : undefined}
          >
            <Select
              value={usesClient ? f.client_id : f.vendor_id}
              onChange={(e) => {
                setManualAlloc(null);
                if (usesClient) set("client_id", e.target.value);
                else set("vendor_id", e.target.value);
              }}
            >
              <option value="">{usesClient ? tr("txn.chooseClient") : tr("txn.chooseVendor")}</option>
              {(usesClient ? L.clients : L.vendors).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {k !== "transfer" && k !== "opening_balance" && (
          <Field label={tr("common.event")} hint={tr("txn.eventHint")}>
            <Select value={f.event_id} onChange={(e) => set("event_id", e.target.value)}>
              <option value="">{tr("txn.noEvent")}</option>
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
          <Field label={k === "expense" ? tr("txn.paidQ") : tr("txn.receivedQ")}>
            <Segmented
              value={f.settle}
              onChange={(v) => set("settle", v)}
              options={[
                { value: "full", label: k === "expense" ? tr("txn.paidFully") : tr("txn.receivedFully") },
                { value: "part", label: k === "expense" ? tr("txn.paidPart") : tr("txn.receivedPart") },
                { value: "none", label: k === "expense" ? tr("txn.notPaid") : tr("txn.notReceived") },
              ]}
            />
            {f.settle === "part" && (
              <div className="mt-3">
                <MoneyInput value={f.paid} onChange={(v) => set("paid", v)} placeholder={k === "expense" ? tr("txn.amountPaidNow") : tr("txn.amountReceivedNow")} />
                {f.amount && f.paid != null && f.paid < f.amount && (
                  <div className="mt-1 text-[13px] text-muted num">
                    {fmt(tr(k === "expense" ? "txn.stillToPay" : "txn.stillToReceive"), { amt: formatINR(f.amount - f.paid) })}
                  </div>
                )}
              </div>
            )}
          </Field>
        )}

        {k === "transfer" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr("txn.from")} required>
              <Select value={f.money_account_id} onChange={(e) => set("money_account_id", e.target.value)}>
                <option value="">{tr("common.choose")}</option>
                {L.moneyAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            </Field>
            <Field label={tr("txn.to")} required>
              <Select value={f.to_money_account_id} onChange={(e) => set("to_money_account_id", e.target.value)}>
                <option value="">{tr("common.choose")}</option>
                {L.moneyAccounts.filter((a) => a.id !== f.money_account_id).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            </Field>
          </div>
        )}

        {k === "opening_balance" && (
          <Field label={tr("txn.account")} required>
            <Select value={f.money_account_id} onChange={(e) => set("money_account_id", e.target.value)}>
              <option value="">{tr("common.choose")}</option>
              {L.moneyAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </Field>
        )}

        {movesMoney && k !== "opening_balance" && (
          <Field label={tr("txn.how")}>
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
                  {tr(`method.${m}`)}
                </button>
              ))}
            </div>
            {accountsForMethod.length > 1 && (
              <Select className="mt-3" value={f.money_account_id} onChange={(e) => set("money_account_id", e.target.value)}>
                <option value="">{f.method === "cash" ? tr("txn.defaultCash") : tr("txn.defaultBank")}</option>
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
                {usesClient ? tr("txn.setAgainstClient") : tr("txn.setAgainstVendor")}
              </div>
              <div className="text-[13px] text-muted num">
                {fmt(tr("txn.allocOf"), { a: formatINR(allocTotal), b: formatINR(f.amount ?? 0) })}
              </div>
            </div>
            {billsQ.isLoading ? (
              <div className="text-[14px] text-muted">{tr("txn.loadingBills")}</div>
            ) : bills.length === 0 ? (
              <div className="text-[14px] text-muted">
                {tr("txn.noBills")}{" "}
                {k.startsWith("payment") && tr("txn.fullAdvance")}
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
                          {formatDate(b.txn_date)} · {tr("txn.due")} <span className="num">{formatINR(b.outstanding_paise)}</span>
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
                <Badge tone="brand">{tr("txn.advance")}</Badge> <span className="num">{formatINR(f.amount - allocTotal)}</span>{" "}
                {tr(usesClient ? "txn.keptClient" : "txn.keptVendor")}
              </div>
            )}
          </div>
        )}

        <Field label={tr("common.date")}>
          <Input type="date" value={f.date} max="2100-12-31" onChange={(e) => set("date", e.target.value)} />
        </Field>

        <Field label={tr("att.optional")}>
          <label className="flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-line-strong bg-card px-3 text-[14px] text-ink-2 hover:bg-card-soft">
            <Paperclip className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate">{file ? file.name : tr("att.pick")}</span>
            {file && <span className="text-[13px] font-semibold text-brand">{tr("att.change")}</span>}
            <input
              type="file"
              accept="image/*,application/pdf"
              className="sr-only"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
        </Field>

        <Field label={tr("txn.whatFor")} hint={tr("txn.whatForHint")}>
          <Input
            value={f.description}
            maxLength={300}
            placeholder={k === "expense" ? tr("txn.phExpense") : k === "income" ? tr("txn.phIncome") : tr("txn.phOther")}
            onChange={(e) => set("description", e.target.value)}
          />
        </Field>

        <button type="button" onClick={() => setMore((m) => !m)} className="flex items-center gap-1 text-[14px] font-semibold text-brand">
          <ChevronDown className={cn("size-4 transition-transform", more && "rotate-180")} />
          {tr("common.moreDetails")}
        </button>
        {more && (
          <div className="grid gap-4 sm:grid-cols-2">
            {isBill && (
              <>
                <Field label={tr("txn.tax")} hint={tr("txn.taxHint")}>
                  <MoneyInput value={f.tax} onChange={(v) => set("tax", v)} />
                </Field>
                <Field label={tr("txn.invoice")}>
                  <Input value={f.invoice_number} maxLength={50} onChange={(e) => set("invoice_number", e.target.value)} />
                </Field>
                {f.settle !== "full" && (
                  <Field label={k === "expense" ? tr("txn.payBy") : tr("txn.dueBy")}>
                    <Input type="date" value={f.due_date} onChange={(e) => set("due_date", e.target.value)} />
                  </Field>
                )}
              </>
            )}
            <Field label={tr("txn.reference")}>
              <Input value={f.reference} maxLength={100} onChange={(e) => set("reference", e.target.value)} />
            </Field>
            <Field label={tr("common.notes")} className="sm:col-span-2">
              <Textarea value={f.notes} onChange={(e) => set("notes", e.target.value)} />
            </Field>
          </div>
        )}

        {correcting && (
          <Field label={tr("txn.whyCorrect")} required>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("txn.whyPh")} />
          </Field>
        )}

        {error && <div className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] font-medium text-neg">{error}</div>}
      </div>
    </Dialog>
  );
}
