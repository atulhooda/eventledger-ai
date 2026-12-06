"use client";

import { AlertTriangle, Check, CheckCircle2, FileText, Info, Pencil, Trash2, XCircle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Input, MoneyInput, Select } from "@/components/ui";
import { cn, formatDate, formatINR } from "@/lib/format";
import { useLookups } from "@/lib/queries";
import { appHref } from "@/lib/routes";
import type { AiDraft, AiIssue } from "@/lib/types";
import { useAiT, type AiKey } from "@/i18n/ai";
import { useAssistant } from "./AssistantProvider";
import { choiceText, draftTitle, issueText } from "./text";

const TXN_KINDS = ["expense", "payment_out", "payment_in", "income", "transfer"] as const;
const METHODS = ["cash", "upi", "bank_transfer", "cheque", "card", "other"] as const;
const EVENT_TYPES = ["wedding", "corporate", "birthday", "exhibition", "concert", "conference", "private", "other"] as const;

/** Picking a candidate sets the id field the backend expects. */
const PICK_FIELD: Record<string, string> = {
  event: "event_id",
  client: "client_id",
  vendor: "vendor_id",
  category: "category_id",
  treat_as: "treat_as",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : null);

export function DraftCard({ draft: given, compact }: { draft: AiDraft; compact?: boolean }) {
  const t = useAiT();
  const a = useAssistant();
  const d = a.latest(given);
  const busy = a.busyDrafts.has(d.id);
  const [editing, setEditing] = useState(false);
  const open = d.status === "ready" || d.status === "needs_info";
  const p = d.payload;
  const blocking = d.issues.filter((i) => i.blocking);
  const notes = d.issues.filter((i) => !i.blocking);
  const uncertain = new Set(
    d.issues.filter((i) => i.code === "uncertain" || i.code === "heard_amount" || i.code === "invalid_gstin").map((i) => i.field),
  );

  const tone = d.status === "ready" ? "brand" : d.status === "needs_info" ? "warn" : d.status === "confirmed" ? "pos" : d.status === "failed" ? "neg" : "neutral";

  return (
    <div
      className={cn(
        "rounded-2xl border bg-card transition-colors",
        d.status === "needs_info" ? "border-warn/40" : d.status === "confirmed" ? "border-pos/30" : "border-line",
        !open && d.status !== "confirmed" && "opacity-70",
      )}
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={tone}>{t(`ai.draft.status.${d.status}` as AiKey)}</Badge>
            {d.source === "receipt" && (
              <span className="flex items-center gap-1 text-[12px] text-muted">
                <FileText className="size-3.5" /> {t("ai.draft.receipt")}
              </span>
            )}
            {d.version > 1 && open && <span className="text-[12px] text-muted">v{d.version}</span>}
          </div>
          <div className="mt-1.5 text-[15px] font-semibold leading-snug text-ink">{draftTitle(t, d)}</div>
        </div>
        {d.kind === "transaction" && num(p.amount_paise) != null && (
          <div className={cn("shrink-0 text-[19px] font-extrabold tracking-tight num", uncertain.has("amount") && "rounded bg-warn-soft px-1")}>
            {formatINR(num(p.amount_paise))}
          </div>
        )}
      </div>

      {!editing && <Summary d={d} uncertain={uncertain} compact={compact} />}
      {editing && open && <Editor d={d} onDone={() => setEditing(false)} />}

      {open && !editing && blocking.length > 0 && (
        <div className="mx-4 mb-3 space-y-2.5 rounded-xl bg-warn-soft/60 px-3 py-2.5">
          {blocking.map((i, n) => (
            <IssueRow key={`${i.field}${n}`} d={d} issue={i} />
          ))}
        </div>
      )}
      {!compact && notes.length > 0 && (
        <ul className="mx-4 mb-3 space-y-1">
          {notes.map((i, n) => (
            <li key={`${i.field}${n}`} className={cn("flex gap-1.5 text-[12.5px]", ["uncertain", "heard_amount", "invalid_gstin"].includes(i.code) || i.code.startsWith("duplicate") ? "text-warn" : "text-muted")}>
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span>{issueText(t, i)}</span>
              {i.candidates && i.code !== "new" && open && (
                <span className="flex flex-wrap gap-1">
                  {i.candidates.slice(0, 3).map((c) => (
                    <button
                      key={c.id}
                      disabled={busy}
                      onClick={() => PICK_FIELD[i.field] && void a.patchDraft(d, { [PICK_FIELD[i.field]]: c.id })}
                      className="rounded-full border border-line px-2 text-[12px] text-ink-2 hover:border-brand hover:text-brand"
                    >
                      {c.name}
                    </button>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {d.status === "failed" && d.error && <div className="mx-4 mb-3 text-[13px] text-neg">{d.error}</div>}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2">
        {open ? (
          <>
            <div className="flex gap-1">
              {!editing && ["transaction", "event_create"].includes(d.kind) && (
                <Button variant="ghost" size="sm" onClick={() => setEditing(true)} disabled={busy}>
                  <Pencil className="size-3.5" /> {t("ai.draft.edit")}
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => void a.discardDraft(d)} disabled={busy}>
                <Trash2 className="size-3.5" /> {t("ai.draft.discard")}
              </Button>
            </div>
            <Button size="sm" onClick={() => void a.confirm([d])} loading={busy} disabled={d.status !== "ready" || editing}>
              <Check className="size-3.5" /> {t("ai.draft.confirm")}
            </Button>
          </>
        ) : d.status === "confirmed" ? (
          <div className="flex w-full items-center justify-between gap-2 px-1 py-0.5 text-[13px]">
            <span className="flex items-center gap-1.5 font-semibold text-pos">
              <CheckCircle2 className="size-4" /> {t("ai.outcome.saved")}
            </span>
            <ResultLink d={d} />
          </div>
        ) : (
          <span className="flex items-center gap-1.5 px-1 py-0.5 text-[13px] text-muted">
            <XCircle className="size-4" /> {t(`ai.draft.status.${d.status}` as AiKey)}
          </span>
        )}
      </div>
    </div>
  );
}

function ResultLink({ d }: { d: AiDraft }) {
  const t = useAiT();
  const path = d.result?.path;
  // Only in-app paths the server built; never follow anything else.
  const href = typeof path === "string" && path.startsWith("/") && !path.startsWith("//") ? appHref(path) : null;
  return href ? (
    <Link href={href} className="font-semibold text-brand hover:underline">
      {t("ai.draft.view")}
    </Link>
  ) : null;
}

function Summary({ d, uncertain, compact }: { d: AiDraft; uncertain: Set<string>; compact?: boolean }) {
  const t = useAiT();
  const p = d.payload;
  const rows: [string, string, string][] = [];
  const hl = (f: string) => (uncertain.has(f) ? f : "");
  if (d.kind === "transaction") {
    rows.push([t("ai.f.kind"), t(`ai.kind.${str(p.kind)}` as AiKey) || str(p.kind), ""]);
    if (str(p.txn_date)) rows.push([t("ai.f.date"), formatDate(str(p.txn_date), { year: true }), hl("invoice_date") || hl("date")]);
    if (d.names.vendor) rows.push([t("ai.f.vendor"), d.names.vendor, hl("vendor")]);
    if (d.names.client) rows.push([t("ai.f.client"), d.names.client, ""]);
    if (d.names.event) rows.push([t("ai.f.event"), d.names.event, ""]);
    if (d.names.category) rows.push([t("ai.f.category"), d.names.category, ""]);
    if (str(p.payment_method)) rows.push([t("ai.f.method"), t(`ai.method.${str(p.payment_method)}` as AiKey), ""]);
    if (num(p.upfront_paid_paise) != null) rows.push([t("ai.f.paidNow"), formatINR(num(p.upfront_paid_paise)), ""]);
    if (!compact) {
      if (str(p.invoice_number)) rows.push([t("ai.f.invoice"), str(p.invoice_number), hl("invoice_number")]);
      if (str(p.gstin)) rows.push([t("ai.f.gstin"), str(p.gstin), hl("gstin")]);
      if (num(p.tax_paise)) rows.push([t("ai.f.tax"), formatINR(num(p.tax_paise)), hl("tax")]);
      if (str(p.description)) rows.push([t("ai.f.description"), str(p.description), ""]);
    }
    if (p.as_advance) rows.push([t("ai.f.advance"), "✓", ""]);
  } else if (d.kind === "event_create") {
    if (str(p.start_date)) rows.push([t("ai.f.startDate"), formatDate(str(p.start_date), { year: true }), ""]);
    if (str(p.event_type)) rows.push([t("ai.f.eventType"), str(p.event_type), ""]);
    if (d.names.client) rows.push([t("ai.f.client"), d.names.client, ""]);
    if (num(p.budget_paise)) rows.push([t("ai.f.budget"), formatINR(num(p.budget_paise)), ""]);
    if (num(p.contract_value_paise)) rows.push([t("ai.f.contract"), formatINR(num(p.contract_value_paise)), ""]);
  }
  const allocs = Array.isArray(p.allocations) ? (p.allocations as { label: string; amount_paise: number }[]) : [];
  if (!rows.length && !allocs.length) return <div className="h-2" />;
  return (
    <div className="px-4 pb-3 pt-2">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13.5px]">
        {rows.map(([k, v, warn]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className={cn("min-w-0 truncate text-ink-2", warn && "rounded bg-warn-soft px-1 text-warn")}>{v}</dd>
          </div>
        ))}
      </dl>
      {allocs.length > 0 && (
        <div className="mt-2 text-[12.5px] text-muted">
          {t("ai.draft.allocations")}:{" "}
          {allocs.map((x) => `${x.label} (${formatINR(x.amount_paise)})`).join(", ")}
        </div>
      )}
    </div>
  );
}

function IssueRow({ d, issue }: { d: AiDraft; issue: AiIssue }) {
  const t = useAiT();
  const a = useAssistant();
  const busy = a.busyDrafts.has(d.id);
  const field = PICK_FIELD[issue.field];
  return (
    <div>
      <div className="flex gap-1.5 text-[13.5px] font-medium text-warn">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span>{issueText(t, issue)}</span>
      </div>
      {field && issue.candidates && issue.candidates.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5 pl-5">
          {issue.candidates.map((c) => (
            <button
              key={c.id}
              disabled={busy}
              onClick={() => void a.patchDraft(d, { [field]: c.id })}
              className="rounded-full border border-line-strong bg-card px-3 py-1 text-[13px] font-medium text-ink hover:border-brand hover:text-brand disabled:opacity-50"
              title={c.detail ?? undefined}
            >
              {choiceText(t, issue, c)}
              {c.detail && <span className="ml-1 text-muted">· {c.detail}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Editor({ d, onDone }: { d: AiDraft; onDone: () => void }) {
  const t = useAiT();
  const a = useAssistant();
  const lk = useLookups();
  const p = d.payload;
  const [v, setV] = useState<Record<string, unknown>>({
    kind: p.kind,
    amount_paise: num(p.amount_paise),
    date: str(p.txn_date),
    category_id: str(p.category_id),
    event_id: str(p.event_id),
    vendor_id: str(p.vendor_id),
    client_id: str(p.client_id),
    payment_method: str(p.payment_method),
    paid_now_paise: num(p.upfront_paid_paise),
    description: str(p.description),
    name: str(p.name),
    start_date: str(p.start_date),
    event_type: str(p.event_type),
    budget_paise: num(p.budget_paise),
    contract_value_paise: num(p.contract_value_paise),
  });
  const set = (k: string, val: unknown) => setV((o) => ({ ...o, [k]: val }));
  const kind = String(v.kind ?? "");
  const busy = a.busyDrafts.has(d.id);

  const save = async () => {
    const ch: Record<string, unknown> = {};
    const differs = (k: string, orig: unknown) => v[k] !== orig && !(v[k] === "" && (orig == null || orig === ""));
    if (d.kind === "transaction") {
      if (differs("kind", p.kind)) ch.kind = v.kind;
      if (differs("amount_paise", num(p.amount_paise)) && v.amount_paise) ch.amount_paise = v.amount_paise;
      if (differs("date", str(p.txn_date)) && v.date) ch.date = v.date;
      if (differs("category_id", str(p.category_id)) && v.category_id) ch.category_id = v.category_id;
      if (differs("event_id", str(p.event_id))) {
        if (v.event_id) ch.event_id = v.event_id;
        else ch.clear_event = true;
      }
      if (differs("vendor_id", str(p.vendor_id))) {
        if (v.vendor_id) ch.vendor_id = v.vendor_id;
        else ch.clear_vendor = true;
      }
      if (differs("client_id", str(p.client_id)) && v.client_id) ch.client_id = v.client_id;
      if (differs("payment_method", str(p.payment_method)) && v.payment_method) ch.payment_method = v.payment_method;
      if (differs("paid_now_paise", num(p.upfront_paid_paise)) && v.paid_now_paise != null) ch.paid_now_paise = v.paid_now_paise;
      if (differs("description", str(p.description))) ch.description = v.description;
    } else {
      if (differs("name", str(p.name)) && v.name) ch.name = v.name;
      if (differs("start_date", str(p.start_date)) && v.start_date) ch.start_date = v.start_date;
      if (differs("event_type", str(p.event_type)) && v.event_type) ch.event_type = v.event_type;
      if (differs("budget_paise", num(p.budget_paise)) && v.budget_paise != null) ch.budget = Number(v.budget_paise) / 100;
      if (differs("contract_value_paise", num(p.contract_value_paise)) && v.contract_value_paise != null)
        ch.contract_value = Number(v.contract_value_paise) / 100;
    }
    if (Object.keys(ch).length === 0) return onDone();
    const r = await a.patchDraft(d, ch);
    if (r) onDone();
  };

  const cats = kind === "income" ? lk.incomeCategories : lk.expenseCategories;
  const lbl = "mb-1 block text-[12.5px] font-medium text-muted";
  return (
    <div className="space-y-3 px-4 pb-3 pt-3">
      {d.kind === "transaction" ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <label>
              <span className={lbl}>{t("ai.f.kind")}</span>
              <Select value={kind} onChange={(e) => set("kind", e.target.value)} className="h-10 text-[14px]">
                {TXN_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`ai.kind.${k}` as AiKey)}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              <span className={lbl}>{t("ai.f.date")}</span>
              <Input type="date" value={String(v.date ?? "")} onChange={(e) => set("date", e.target.value)} className="h-10 text-[14px]" />
            </label>
          </div>
          <label className="block">
            <span className={lbl}>{t("ai.f.amount")}</span>
            <MoneyInput value={(v.amount_paise as number | null) ?? null} onChange={(x) => set("amount_paise", x)} />
          </label>
          {(kind === "expense" || kind === "income") && (
            <label className="block">
              <span className={lbl}>{t("ai.f.category")}</span>
              <Select value={String(v.category_id ?? "")} onChange={(e) => set("category_id", e.target.value)} className="h-10 text-[14px]">
                <option value="">{t("ai.f.none")}</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {(kind === "expense" || kind === "payment_out") && (
            <label className="block">
              <span className={lbl}>{t("ai.f.vendor")}</span>
              <Select value={String(v.vendor_id ?? "")} onChange={(e) => set("vendor_id", e.target.value)} className="h-10 text-[14px]">
                <option value="">{t("ai.f.none")}</option>
                {lk.vendors.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {(kind === "income" || kind === "payment_in") && (
            <label className="block">
              <span className={lbl}>{t("ai.f.client")}</span>
              <Select value={String(v.client_id ?? "")} onChange={(e) => set("client_id", e.target.value)} className="h-10 text-[14px]">
                <option value="">{t("ai.f.none")}</option>
                {lk.clients.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {kind !== "transfer" && (
            <label className="block">
              <span className={lbl}>{t("ai.f.event")}</span>
              <Select value={String(v.event_id ?? "")} onChange={(e) => set("event_id", e.target.value)} className="h-10 text-[14px]">
                <option value="">{t("ai.f.none")}</option>
                {lk.events.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label>
              <span className={lbl}>{t("ai.f.method")}</span>
              <Select value={String(v.payment_method ?? "")} onChange={(e) => set("payment_method", e.target.value)} className="h-10 text-[14px]">
                <option value="">{t("ai.f.none")}</option>
                {METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`ai.method.${m}` as AiKey)}
                  </option>
                ))}
              </Select>
            </label>
            {(kind === "expense" || kind === "income") && (
              <label>
                <span className={lbl}>{t("ai.f.paidNow")}</span>
                <MoneyInput value={(v.paid_now_paise as number | null) ?? null} onChange={(x) => set("paid_now_paise", x)} />
              </label>
            )}
          </div>
          <label className="block">
            <span className={lbl}>{t("ai.f.description")}</span>
            <Input value={String(v.description ?? "")} onChange={(e) => set("description", e.target.value)} className="h-10 text-[14px]" />
          </label>
        </>
      ) : (
        <>
          <label className="block">
            <span className={lbl}>{t("ai.f.name")}</span>
            <Input value={String(v.name ?? "")} onChange={(e) => set("name", e.target.value)} className="h-10 text-[14px]" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>
              <span className={lbl}>{t("ai.f.startDate")}</span>
              <Input type="date" value={String(v.start_date ?? "")} onChange={(e) => set("start_date", e.target.value)} className="h-10 text-[14px]" />
            </label>
            <label>
              <span className={lbl}>{t("ai.f.eventType")}</span>
              <Select value={String(v.event_type ?? "")} onChange={(e) => set("event_type", e.target.value)} className="h-10 text-[14px]">
                {EVENT_TYPES.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label>
              <span className={lbl}>{t("ai.f.budget")}</span>
              <MoneyInput value={(v.budget_paise as number | null) ?? null} onChange={(x) => set("budget_paise", x)} />
            </label>
            <label>
              <span className={lbl}>{t("ai.f.contract")}</span>
              <MoneyInput value={(v.contract_value_paise as number | null) ?? null} onChange={(x) => set("contract_value_paise", x)} />
            </label>
          </div>
        </>
      )}
      <p className="text-[12.5px] text-muted">{t("ai.draft.changedNote")}</p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          {t("ai.draft.cancelEdit")}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void save()} loading={busy}>
          {t("ai.draft.saveChanges")}
        </Button>
      </div>
    </div>
  );
}
