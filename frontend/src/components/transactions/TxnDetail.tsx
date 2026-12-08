"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmt, tEnum } from "@/i18n/dict";
import { formatDate, formatINR } from "@/lib/format";
import { useInvalidateFinancials } from "@/lib/queries";
import { clientHref, eventHref, vendorHref } from "@/lib/routes";
import { useCan, useSession } from "@/lib/session";
import { useEntry } from "@/components/forms/EntryProvider";
import { Badge, Button, Dialog, Field, Input, Label, Skeleton, useToast } from "@/components/ui";
import { direction, kindLabel, txnTitle } from "./TxnRow";
import { openDocument } from "@/components/assistant/ReceiptScan";
import { FileText, Paperclip, X } from "lucide-react";

export function TxnDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { advanced, orgId, t: tr } = useSession();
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
  const docs = useQuery({
    queryKey: ["transactions", orgId, "documents", id],
    queryFn: () => api.ai.documentsForTxn(id!),
    enabled: !!id,
  });
  const qc = useQueryClient();
  const refreshDocs = () => qc.invalidateQueries({ queryKey: ["transactions", orgId, "documents", id] });
  const attach = useMutation({
    mutationFn: (f: File) => api.attachToTxn(id!, f),
    onSuccess: async () => {
      await refreshDocs();
      toast(tr("att.added"));
    },
    onError: (e) => toast(e instanceof Error ? e.message : tr("common.couldNotSave"), "neg"),
  });
  const detach = useMutation({
    mutationFn: (docId: string) => api.detachFromTxn(id!, docId),
    onSuccess: async () => {
      await refreshDocs();
      toast(tr("att.removed"));
    },
    onError: (e) => toast(e instanceof Error ? e.message : tr("common.couldNotDelete"), "neg"),
  });
  const t = q.data;

  const reverse = useMutation({
    mutationFn: () => api.reverseTransaction(id!, reason.trim()),
    onSuccess: async () => {
      await invalidate();
      toast(tr("det.undoneToast"));
      setUndoing(false);
      setReason("");
    },
    onError: (e) => toast(e instanceof Error ? e.message : tr("det.couldNotUndo"), "neg"),
  });
  const confirm = useMutation({
    mutationFn: () => api.confirmTransaction(id!),
    onSuccess: async () => {
      await invalidate();
      toast(tr("det.confirmed"));
    },
    onError: (e) => toast(e instanceof Error ? e.message : tr("det.couldNotConfirm"), "neg"),
  });
  const del = useMutation({
    mutationFn: () => api.deleteTransaction(id!),
    onSuccess: async () => {
      await invalidate();
      toast(tr("det.draftDeleted"));
      onClose();
    },
  });

  const rows: [string, React.ReactNode][] = t
    ? ([
        [tr("common.type"), kindLabel(tr, t.kind)],
        [tr("common.date"), formatDate(t.txn_date, { year: true })],
        [tr("common.category"), t.category_name],
        [tr("common.event"), t.event_name && t.event_id ? <Link className="text-brand" href={eventHref(t.event_id)}>{t.event_name}</Link> : null],
        [tr("common.client"), t.client_name && t.client_id ? <Link className="text-brand" href={clientHref(t.client_id)}>{t.client_name}</Link> : null],
        [tr("common.vendor"), t.vendor_name && t.vendor_id ? <Link className="text-brand" href={vendorHref(t.vendor_id)}>{t.vendor_name}</Link> : null],
        [tr("det.paidVia"), t.payment_method ? `${tr(`method.${t.payment_method}`)}${t.money_account_name ? ` · ${t.money_account_name}` : ""}` : t.money_account_name],
        [tr("det.toAccount"), t.to_money_account_name],
        [tr("det.tax"), t.tax_paise ? formatINR(t.tax_paise) : null],
        [t.kind === "expense" ? tr("det.paidSoFar") : tr("det.receivedSoFar"), t.settled_paise != null ? formatINR(t.settled_paise) : null],
        [t.kind === "expense" ? tr("det.stillToPay") : tr("det.stillToReceive"), t.outstanding_paise ? formatINR(t.outstanding_paise) : null],
        [tr("txn.dueBy"), t.due_date ? formatDate(t.due_date, { year: true }) : null],
        [tr("det.billNo"), t.invoice_number],
        [tr("det.reference"), t.reference],
        [tr("common.notes"), t.notes],
        [tr("det.undoneBecause"), t.reversal_reason],
        [tr("det.enteredVia"), t.source !== "manual" ? tEnum(tr, "source", t.source) : null],
      ] as [string, React.ReactNode][]).filter(([, v]) => v != null && v !== "")
    : [];

  const dir = t ? direction(t.kind) : "neutral";

  return (
    <Dialog
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      title={t ? txnTitle(t, tr) : tr("det.entry")}
      wide
      footer={
        t && (
          <>
            {t.status === "draft" && can.writeTxn && (
              <>
                <Button variant="ghost" loading={del.isPending} onClick={() => del.mutate()}>{tr("det.deleteDraft")}</Button>
                <Button variant="secondary" onClick={() => { onClose(); entry.editTxn(t); }}>{tr("action.edit")}</Button>
                <Button loading={confirm.isPending} onClick={() => confirm.mutate()}>{tr("action.confirm")}</Button>
              </>
            )}
            {t.status === "confirmed" && can.reverse && !undoing && (
              <>
                <Button variant="secondary" onClick={() => setUndoing(true)}>{tr("action.reverse")}</Button>
                {(t.kind === "expense" || t.kind === "income" || t.kind === "payment_in" || t.kind === "payment_out" || t.kind === "transfer") && (
                  <Button variant="dark" onClick={() => { onClose(); entry.editTxn(t); }}>{tr("action.correct")}</Button>
                )}
              </>
            )}
            {t.status === "confirmed" && !can.reverse && (
              <span className="text-[13.5px] text-muted">{tr("det.onlyOwner")}</span>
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
              {t.status === "draft" && <Badge tone="warn">{tr("det.draftBadge")}</Badge>}
              {t.status === "confirmed" && <Badge tone="pos">{tr("det.confirmed")}</Badge>}
              {t.status === "reversed" && <Badge>{tr("txn.undone")}</Badge>}
              {t.corrects_id && <Badge tone="brand">{tr("det.correction")}</Badge>}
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
                {tr("det.undoExplain")}
              </p>
              <Field label={tr("det.why")} required>
                <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("det.whyPh")} />
              </Field>
              <div className="mt-3 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setUndoing(false)}>{tr("event.keep")}</Button>
                <Button variant="danger" disabled={reason.trim().length < 2} loading={reverse.isPending} onClick={() => reverse.mutate()}>
                  {tr("action.reverse")}
                </Button>
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <Label>{tr("att.title")}</Label>
              {can.writeTxn && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-semibold text-brand hover:underline">
                  <Paperclip className="size-4" /> {attach.isPending ? tr("att.uploading") : tr("att.add")}
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="sr-only"
                    disabled={attach.isPending}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) attach.mutate(f);
                    }}
                  />
                </label>
              )}
            </div>
            {(docs.data ?? []).length === 0 ? (
              <p className="rounded-2xl border border-dashed border-line px-4 py-3 text-[14px] text-muted">{tr("att.none")}</p>
            ) : (
              <ul className="divide-y divide-line rounded-2xl border border-line">
                {docs.data!.map((d) => (
                  <li key={d.id} className="flex items-center gap-2 pr-2">
                    <button
                      onClick={() => void openDocument(d.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-4 py-2.5 text-left text-[14.5px] text-brand hover:bg-card-soft"
                    >
                      <FileText className="size-4 shrink-0" /> <span className="truncate">{d.filename}</span>
                    </button>
                    {can.writeTxn && (
                      <button
                        onClick={() => detach.mutate(d.id)}
                        disabled={detach.isPending}
                        aria-label={tr("att.remove")}
                        title={tr("att.remove")}
                        className="grid size-8 place-items-center rounded-lg text-muted hover:bg-black/5 hover:text-neg"
                      >
                        <X className="size-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {t.allocations.length > 0 && (
            <div>
              <Label className="mb-2">{tr("det.settlements")}</Label>
              <ul className="divide-y divide-line rounded-2xl border border-line">
                {t.allocations.map((a) => (
                  <li key={a.id} className="flex justify-between px-4 py-2.5 text-[14.5px]">
                    <Link className="text-brand" href={`/transactions?open=${a.payment_txn_id === t.id ? a.target_txn_id : a.payment_txn_id}`}>
                      {a.payment_txn_id === t.id ? tr("det.settlesBill") : tr("det.settledBy")}
                    </Link>
                    <span className="font-semibold num">{formatINR(a.amount_paise)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {advanced && (
            <div>
              <Label className="mb-2">{tr("det.journal")}</Label>
              {j.isLoading ? (
                <Skeleton className="h-24" />
              ) : !j.data?.length ? (
                <div className="text-[14px] text-muted">{tr("det.noJournal")}</div>
              ) : (
                j.data.map((je) => (
                  <div key={je.id} className="mb-3 overflow-hidden rounded-2xl border border-line">
                    <div className="flex justify-between bg-card-soft px-4 py-2 text-[13px] text-muted">
                      <span>
                        {fmt(tr("rep.voucher"), { type: tEnum(tr, "voucher", je.voucher_type) })} · {formatDate(je.date, { year: true })}{" "}
                        {je.is_reversal && <Badge>{tr("det.reversal")}</Badge>}
                      </span>
                    </div>
                    <table className="w-full text-[14px]">
                      <thead>
                        <tr className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                          <th className="px-4 py-2 text-left font-medium">{tr("rep.account")}</th>
                          <th className="px-4 py-2 text-right font-medium">{tr("rep.debit")}</th>
                          <th className="px-4 py-2 text-right font-medium">{tr("rep.credit")}</th>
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
