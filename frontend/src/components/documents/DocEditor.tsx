"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, ListPlus, Plus, Trash2, Wand2 } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { fmt } from "@/i18n/dict";
import { formatINR, todayISO } from "@/lib/format";
import { useLookups } from "@/lib/queries";
import { useSession } from "@/lib/session";
import type { ClientDoc, DocInput, DocKind, DocLineInput } from "@/lib/types";
import { Button, Card, Field, Input, Label, MoneyInput, Select, Textarea, useToast } from "@/components/ui";

const GST_RATES = [0, 500, 1200, 1800, 2800];

type Row = {
  key: string;
  description: string;
  category: string | null;
  quantity: string;
  rate: number | null;
  gst: number;
  // Work sheet columns: the booking a line belongs to, and its days
  date: string;
  billNo: string;
  venue: string;
  days: string;
  // Quotation: size / specification
  details: string;
};

let seq = 0;
const newKey = () => `r${++seq}`;
const blankRow = (p?: Partial<Row>): Row => ({
  key: newKey(),
  description: "",
  category: null,
  quantity: "1",
  rate: null,
  gst: 0,
  date: "",
  billNo: "",
  venue: "",
  days: "1",
  details: "",
  ...p,
});

/** Same arithmetic as the server: quantity x days x rate, integer paise, half-up, GST per line. */
function lineMoney(r: Row): { amount: number; tax: number } {
  const q = Number(r.quantity);
  const d = Number(r.days || "1");
  if (!r.rate || !Number.isFinite(q) || q <= 0 || !Number.isFinite(d) || d <= 0) return { amount: 0, tax: 0 };
  const amount = Math.round(q * d * r.rate);
  return { amount, tax: Math.floor((amount * r.gst + 5000) / 10000) };
}

export function DocEditor({
  kind,
  initial,
  preset,
  onSaved,
  onCancel,
}: {
  kind: DocKind;
  initial?: ClientDoc;
  preset?: { event_id?: string; client_id?: string };
  onSaved: (d: ClientDoc) => void;
  onCancel?: () => void;
}) {
  const { t } = useSession();
  const lk = useLookups();
  const toast = useToast();
  const qc = useQueryClient();
  const isWO = kind === "work_order";
  const [idem] = useState(() => crypto.randomUUID());
  const [eventId, setEventId] = useState(initial?.event_id ?? preset?.event_id ?? "");
  const [clientId, setClientId] = useState(
    initial?.client_id ?? preset?.client_id ?? lk.events.find((e) => e.id === preset?.event_id)?.client_id ?? "",
  );
  const [docDate, setDocDate] = useState(initial?.doc_date ?? todayISO());
  const [validUntil, setValidUntil] = useState(initial?.valid_until ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const eventVenue = (id: string) => lk.events.find((e) => e.id === id)?.venue ?? "";
  const [venue, setVenue] = useState(initial?.venue ?? eventVenue(initial?.event_id ?? preset?.event_id ?? ""));
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [terms, setTerms] = useState(initial?.terms ?? (initial || isWO ? "" : t("doc.termsDefaultQ")));
  const [rows, setRows] = useState<Row[]>(
    initial?.lines.length
      ? initial.lines.map((l) =>
          blankRow({
            description: l.description,
            category: l.category,
            quantity: String(l.quantity),
            rate: l.rate_paise,
            gst: l.gst_rate_bp,
            date: l.line_date ?? "",
            billNo: l.bill_no ?? "",
            venue: l.venue ?? "",
            days: String(l.days ?? 1),
            details: l.details ?? "",
          }),
        )
      : [blankRow(isWO ? { date: todayISO(), venue: eventVenue(preset?.event_id ?? "") } : undefined)],
  );
  const [error, setError] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);

  const setRow = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const money = rows.map(lineMoney);
  const subtotal = money.reduce((s, m) => s + m.amount, 0);
  const tax = money.reduce((s, m) => s + m.tax, 0);

  const pickEvent = (id: string) => {
    setEventId(id);
    const ev = lk.events.find((e) => e.id === id);
    if (ev?.client_id && !clientId) setClientId(ev.client_id);
    if (ev?.venue && !venue) setVenue(ev.venue);
    // Work sheet rows with no venue yet take the event's venue.
    if (isWO && ev?.venue) setRows((rs) => rs.map((r) => (r.venue ? r : { ...r, venue: ev.venue ?? "" })));
  };

  /** Work sheet: another element in the same booking keeps its date, bill no and venue. */
  const addItem = () =>
    setRows((rs) => {
      const last = rs[rs.length - 1];
      return [...rs, blankRow(isWO && last ? { date: last.date, billNo: last.billNo, venue: last.venue, days: last.days } : undefined)];
    });
  const addBooking = () => setRows((rs) => [...rs, blankRow({ date: todayISO(), venue: eventVenue(eventId) })]);

  async function fill(group: "category" | "item") {
    setError(null);
    if (!eventId) return setError(t("doc.fillNeedsEvent"));
    setFilling(true);
    try {
      const lines = await api.expenditureLines(eventId, group);
      if (!lines.length) return setError(t("doc.fillEmpty"));
      setRows(
        lines.map((l) =>
          blankRow({
            description: l.description,
            category: l.category,
            quantity: String(l.quantity),
            rate: l.rate_paise,
            gst: l.gst_rate_bp,
            date: l.line_date ?? "",
            billNo: l.bill_no ?? "",
            venue: l.venue ?? "",
          }),
        ),
      );
      if (!title && isWO) {
        const ev = lk.events.find((e) => e.id === eventId);
        if (ev) setTitle(ev.name);
      }
      toast(fmt(t("doc.fillDone"), { n: lines.length }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.couldNotSave"));
    } finally {
      setFilling(false);
    }
  }

  const save = useMutation({
    mutationFn: async () => {
      const lines: DocLineInput[] = rows
        .filter((r) => r.description.trim() || r.rate)
        .map((r) => ({
          description: r.description.trim(),
          category: r.category,
          quantity: r.quantity.trim() || "1",
          rate_paise: r.rate ?? 0,
          gst_rate_bp: r.gst,
          line_date: r.date || null,
          bill_no: r.billNo.trim() || null,
          venue: r.venue.trim() || null,
          details: r.details.trim() || null,
          days: r.days.trim() || "1",
        }));
      if (!lines.length || lines.some((l) => !l.description)) throw new ApiError(422, "client", t("doc.needItem"));
      const body: DocInput = {
        kind,
        client_id: clientId || null,
        event_id: eventId || null,
        doc_date: docDate || null,
        valid_until: !isWO && validUntil ? validUntil : null,
        title: title.trim() || null,
        venue: venue.trim() || null,
        notes: notes.trim() || null,
        terms: terms.trim() || null,
        lines,
      };
      if (!initial) return api.createDocument(body, idem);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { kind: _k, ...patch } = body;
      return api.patchDocument(initial.id, {
        ...patch,
        clear_client: !clientId,
        clear_event: !eventId,
        clear_valid_until: !isWO && !validUntil,
        client_id: clientId || undefined,
        event_id: eventId || undefined,
        valid_until: validUntil || undefined,
      });
    },
    onSuccess: async (d) => {
      await qc.invalidateQueries({ queryKey: ["documents"] });
      toast(t("doc.saved"));
      onSaved(d);
    },
    onError: (e) => setError(e instanceof Error ? e.message : t("common.couldNotSave")),
  });

  return (
    <div className="space-y-6">
      <Card className="grid gap-4 p-6 sm:grid-cols-2 xl:grid-cols-4">
        <Field label={t("doc.event")} className="xl:col-span-2">
          <Select value={eventId} onChange={(e) => pickEvent(e.target.value)}>
            <option value="">{t("doc.none")}</option>
            {lk.events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("doc.client")} className="xl:col-span-2">
          <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">{t("doc.none")}</option>
            {lk.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("doc.date")}>
          <Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} />
        </Field>
        {!isWO && (
          <Field label={t("doc.validUntil")}>
            <Input type="date" value={validUntil} min={docDate} onChange={(e) => setValidUntil(e.target.value)} />
          </Field>
        )}
        <Field label={t("doc.title")} className={isWO ? "sm:col-span-1 xl:col-span-3" : "xl:col-span-2"}>
          <Input value={title} maxLength={200} placeholder={isWO ? t("doc.titlePhWO") : t("doc.titlePhQ")} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        {!isWO && (
          <Field label={t("doc.sheet.venue")} className="sm:col-span-2 xl:col-span-4">
            <Input value={venue} maxLength={300} placeholder={t("doc.venuePh")} onChange={(e) => setVenue(e.target.value)} />
          </Field>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-6">
          <Label>{t("doc.items")}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] text-muted">
              <Wand2 className="mr-1 inline size-4 align-[-3px]" />
              {t("doc.fill")}:
            </span>
            <Button size="sm" variant="secondary" loading={filling} onClick={() => void fill("category")}>
              {t("doc.fillByCategory")}
            </Button>
            <Button size="sm" variant="secondary" disabled={filling} onClick={() => void fill("item")}>
              <ListPlus className="size-4" /> {t("doc.fillByItem")}
            </Button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className={`w-full text-[14.5px] ${isWO ? "min-w-[1120px]" : "min-w-[860px]"}`}>
            <thead>
              <tr className="border-y border-line bg-card-soft text-left font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                {isWO && (
                  <>
                    <th className="w-40 py-2.5 pl-4 pr-2 font-medium">{t("doc.date")}</th>
                    <th className="w-28 px-2 py-2.5 font-medium">{t("doc.sheet.billNo")}</th>
                    <th className="w-44 px-2 py-2.5 font-medium">{t("doc.sheet.venue")}</th>
                  </>
                )}
                <th className={`py-2.5 pr-2 font-medium ${isWO ? "pl-2" : "pl-4"}`}>{isWO ? t("doc.sheet.elements") : t("doc.sheet.particulars")}</th>
                {!isWO && <th className="w-52 px-2 py-2.5 font-medium">{t("doc.sheet.details")}</th>}
                <th className="w-20 px-2 py-2.5 text-right font-medium">{t("doc.qty")}</th>
                {isWO && <th className="w-20 px-2 py-2.5 text-right font-medium">{t("doc.sheet.days")}</th>}
                <th className="w-36 px-2 py-2.5 text-right font-medium">{t("doc.rate")}</th>
                {!isWO && <th className="w-28 px-2 py-2.5 text-right font-medium">{t("doc.gst")}</th>}
                <th className="w-32 px-2 py-2.5 text-right font-medium">{t("doc.amount")}</th>
                <th className="w-12" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r, i) => (
                <tr key={r.key} className="align-top">
                  {isWO && (
                    <>
                      <td className="py-2.5 pl-4 pr-2">
                        <Input type="date" value={r.date} onChange={(e) => setRow(r.key, { date: e.target.value })} aria-label={t("doc.date")} />
                      </td>
                      <td className="px-2 py-2.5">
                        <Input value={r.billNo} maxLength={60} onChange={(e) => setRow(r.key, { billNo: e.target.value })} aria-label={t("doc.sheet.billNo")} />
                      </td>
                      <td className="px-2 py-2.5">
                        <Input value={r.venue} maxLength={300} onChange={(e) => setRow(r.key, { venue: e.target.value })} aria-label={t("doc.sheet.venue")} />
                      </td>
                    </>
                  )}
                  <td className={`py-2.5 pr-2 ${isWO ? "pl-2" : "pl-4"}`}>
                    <Input value={r.description} maxLength={300} placeholder={t("doc.item")} onChange={(e) => setRow(r.key, { description: e.target.value })} aria-label={t("doc.item")} />
                  </td>
                  {!isWO && (
                    <td className="px-2 py-2.5">
                      <Input value={r.details} maxLength={300} placeholder={t("doc.detailsPh")} onChange={(e) => setRow(r.key, { details: e.target.value })} aria-label={t("doc.sheet.details")} />
                    </td>
                  )}
                  <td className="px-2 py-2.5">
                    <Input inputMode="decimal" className="text-right num" value={r.quantity} onChange={(e) => setRow(r.key, { quantity: e.target.value })} aria-label={t("doc.qty")} />
                  </td>
                  {isWO && (
                    <td className="px-2 py-2.5">
                      <Input inputMode="decimal" className="text-right num" value={r.days} onChange={(e) => setRow(r.key, { days: e.target.value })} aria-label={t("doc.sheet.days")} />
                    </td>
                  )}
                  <td className="px-2 py-2.5">
                    <MoneyInput value={r.rate} onChange={(v) => setRow(r.key, { rate: v })} />
                  </td>
                  {!isWO && (
                    <td className="px-2 py-2.5">
                      <Select value={r.gst} onChange={(e) => setRow(r.key, { gst: Number(e.target.value) })} aria-label={t("doc.gst")}>
                        {GST_RATES.map((g) => (
                          <option key={g} value={g}>
                            {g / 100}%
                          </option>
                        ))}
                      </Select>
                    </td>
                  )}
                  <td className="px-2 py-2.5 pt-4 text-right font-semibold num">{formatINR(money[i].amount + money[i].tax)}</td>
                  <td className="px-2 py-2.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("doc.removeItem")}
                      disabled={rows.length === 1}
                      onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-6 px-6 py-5">
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={addItem}>
              <Plus className="size-4" /> {t("doc.addItem")}
            </Button>
            {isWO && (
              <Button variant="secondary" size="sm" onClick={addBooking}>
                <CalendarPlus className="size-4" /> {t("doc.addBooking")}
              </Button>
            )}
          </div>
          <dl className="w-full max-w-xs space-y-1.5 text-[15px]">
            <div className="flex justify-between">
              <dt className="text-muted">{t("doc.subtotal")}</dt>
              <dd className="num">{formatINR(subtotal)}</dd>
            </div>
            {tax > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted">{t("doc.gst")}</dt>
                <dd className="num">{formatINR(tax)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-line pt-2 text-[18px] font-extrabold">
              <dt>{t("doc.total")}</dt>
              <dd className="num">{formatINR(subtotal + tax)}</dd>
            </div>
          </dl>
        </div>
      </Card>

      <Card className="grid gap-4 p-6 sm:grid-cols-2">
        <Field label={t("doc.notes")}>
          <Textarea rows={4} value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Field label={t("doc.terms")}>
          <Textarea rows={4} value={terms} maxLength={4000} onChange={(e) => setTerms(e.target.value)} />
        </Field>
      </Card>

      {error && <p className="rounded-xl bg-neg-soft px-4 py-3 text-[14px] text-neg">{error}</p>}

      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {t("doc.cancelEdit")}
          </Button>
        )}
        <Button size="lg" loading={save.isPending} onClick={() => { setError(null); save.mutate(); }}>
          {t("doc.save")}
        </Button>
      </div>
    </div>
  );
}
