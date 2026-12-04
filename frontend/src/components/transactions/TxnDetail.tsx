"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatDate, formatINR, titleCase } from "@/lib/format";
import { useInvalidateFinancials } from "@/lib/queries";
import { useCan, useSession } from "@/lib/session";
import { useEntry } from "@/components/forms/EntryProvider";
import { Badge, Button, Dialog, Field, Input, Label, Skeleton, useToast } from "@/components/ui";
import { KIND_LABEL, direction, txnTitle } from "./TxnRow";

export function TxnDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { advanced, orgId } = useSession();
  const can = useCan();
  const entry = useEntry();
  const toast = useToast();
  const invalidate = useInvalidateFinancials();
  const [undoing, setUndoing] = useState(false);
  const [reason, setReason] = useState("");
  const q = useQuery({ queryKey: ["transactions", orgId, "one", id], queryFn: () => api.transaction(id!), enabled: !!id });
  const j = useQuery({
    queryKey: ["transactions", orgId, "journal", id],
    queryFn: () => api.transactionJournal(id!),
    enabled: !!id && advanced,
  });
  const t = q.data;

  const reverse = useMutation({
    mutationFn: () => api.reverseTransaction(id!, reason.trim()),
    onSuccess: async () => {
      await invalidate();
      toast("Entry undone. The original stays in history.");
      setUndoing(false);
      setReason("");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "Could not undo", "neg"),
  });
  const confirm = useMutation({
    mutationFn: () => api.confirmTransaction(id!),
    onSuccess: async () => {
      await invalidate();
      toast("Confirmed");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "Could not confirm", "neg"),
  });
  const del = useMutation({
    mutationFn: () => api.deleteTransaction(id!),
    onSuccess: async () => {
      await invalidate();
      toast("Draft deleted");
      onClose();
    },
  });

  const rows: [string, React.ReactNode][] = t
    ? ([
        ["Type", KIND_LABEL[t.kind]],
        ["Date", formatDate(t.txn_date, { year: true })],
        ["Category", t.category_name],
        ["Event", t.event_name && t.event_id ? <Link className="text-brand" href={`/events/${t.event_id}`}>{t.event_name}</Link> : null],
        ["Client", t.client_name && t.client_id ? <Link className="text-brand" href={`/clients/${t.client_id}`}>{t.client_name}</Link> : null],
        ["Vendor", t.vendor_name && t.vendor_id ? <Link className="text-brand" href={`/vendors/${t.vendor_id}`}>{t.vendor_name}</Link> : null],
        ["Paid via", t.payment_method ? `${titleCase(t.payment_method)}${t.money_account_name ? ` · ${t.money_account_name}` : ""}` : t.money_account_name],
        ["To account", t.to_money_account_name],
        ["GST / tax", t.tax_paise ? formatINR(t.tax_paise) : null],
        [t.kind === "expense" ? "Paid so far" : "Received so far", t.settled_paise != null ? formatINR(t.settled_paise) : null],
        [t.kind === "expense" ? "Still to pay" : "Still to receive", t.outstanding_paise ? formatINR(t.outstanding_paise) : null],
        ["Due by", t.due_date ? formatDate(t.due_date, { year: true }) : null],
        ["Bill no.", t.invoice_number],
        ["Reference", t.reference],
        ["Notes", t.notes],
        ["Undone because", t.reversal_reason],
        ["Entered via", t.source !== "manual" ? titleCase(t.source) : null],
      ] as [string, React.ReactNode][]).filter(([, v]) => v != null && v !== "")
    : [];

  const dir = t ? direction(t.kind) : "neutral";

  return (
    <Dialog
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      title={t ? txnTitle(t) : "Entry"}
      wide
      footer={
        t && (
          <>
            {t.status === "draft" && can.writeTxn && (
              <>
                <Button variant="ghost" loading={del.isPending} onClick={() => del.mutate()}>Delete draft</Button>
                <Button variant="secondary" onClick={() => { onClose(); entry.editTxn(t); }}>Edit</Button>
                <Button loading={confirm.isPending} onClick={() => confirm.mutate()}>Confirm</Button>
              </>
            )}
            {t.status === "confirmed" && can.reverse && !undoing && (
              <>
                <Button variant="secondary" onClick={() => setUndoing(true)}>Undo entry</Button>
                {(t.kind === "expense" || t.kind === "income" || t.kind === "payment_in" || t.kind === "payment_out" || t.kind === "transfer") && (
                  <Button variant="dark" onClick={() => { onClose(); entry.editTxn(t); }}>Correct</Button>
                )}
              </>
            )}
            {t.status === "confirmed" && !can.reverse && (
              <span className="text-[13.5px] text-muted">Only the owner or accountant can undo or correct a confirmed entry.</span>
            )}
          </>
        )
      }
    >
      {!t ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className={`text-[40px] font-extrabold tracking-tight num ${dir === "in" ? "text-pos" : ""}`}>
              {dir === "in" ? "+" : dir === "out" ? "−" : ""}
              {formatINR(t.amount_paise)}
            </div>
            <div className="flex gap-2">
              {t.status === "draft" && <Badge tone="warn">Draft — not in your books yet</Badge>}
              {t.status === "confirmed" && <Badge tone="pos">Confirmed</Badge>}
              {t.status === "reversed" && <Badge>Undone</Badge>}
              {t.corrects_id && <Badge tone="brand">Correction</Badge>}
            </div>
          </div>
          <dl className="divide-y divide-line rounded-2xl border border-line">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-6 px-4 py-2.5 text-[14.5px]">
                <dt className="text-muted">{k}</dt>
                <dd className="text-right font-medium">{v}</dd>
              </div>
            ))}
          </dl>

          {undoing && (
            <div className="rounded-2xl border border-line bg-card-soft p-4">
              <p className="mb-3 text-[14.5px] text-ink-2">
                Undoing adds an opposite entry so your books are as if this never happened. The original stays visible for the
                record.
              </p>
              <Field label="Why?" required>
                <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. entered twice" />
              </Field>
              <div className="mt-3 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setUndoing(false)}>Keep it</Button>
                <Button variant="danger" disabled={reason.trim().length < 2} loading={reverse.isPending} onClick={() => reverse.mutate()}>
                  Undo entry
                </Button>
              </div>
            </div>
          )}

          {t.allocations.length > 0 && (
            <div>
              <Label className="mb-2">Settlements</Label>
              <ul className="divide-y divide-line rounded-2xl border border-line">
                {t.allocations.map((a) => (
                  <li key={a.id} className="flex justify-between px-4 py-2.5 text-[14.5px]">
                    <Link className="text-brand" href={`/transactions?open=${a.payment_txn_id === t.id ? a.target_txn_id : a.payment_txn_id}`}>
                      {a.payment_txn_id === t.id ? "Settles a bill" : "Settled by a payment"}
                    </Link>
                    <span className="font-semibold num">{formatINR(a.amount_paise)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {advanced && (
            <div>
              <Label className="mb-2">Accounting entries (double entry)</Label>
              {j.isLoading ? (
                <Skeleton className="h-24" />
              ) : !j.data?.length ? (
                <div className="text-[14px] text-muted">Drafts have no accounting entries until confirmed.</div>
              ) : (
                j.data.map((je) => (
                  <div key={je.id} className="mb-3 overflow-hidden rounded-2xl border border-line">
                    <div className="flex justify-between bg-card-soft px-4 py-2 text-[13px] text-muted">
                      <span>
                        {titleCase(je.voucher_type)} voucher · {formatDate(je.date, { year: true })} {je.is_reversal && <Badge>Reversal</Badge>}
                      </span>
                    </div>
                    <table className="w-full text-[14px]">
                      <thead>
                        <tr className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                          <th className="px-4 py-2 text-left font-medium">Account</th>
                          <th className="px-4 py-2 text-right font-medium">Debit</th>
                          <th className="px-4 py-2 text-right font-medium">Credit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {je.lines.map((l, i) => (
                          <tr key={i}>
                            <td className="px-4 py-2">
                              <span className="text-muted">{l.account_code}</span> {l.account_name}
                            </td>
                            <td className="px-4 py-2 text-right num">{l.debit_paise ? formatINR(l.debit_paise) : ""}</td>
                            <td className="px-4 py-2 text-right num">{l.credit_paise ? formatINR(l.credit_paise) : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
