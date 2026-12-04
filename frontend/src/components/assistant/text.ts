import { formatINR } from "@/lib/format";
import type { AiCandidate, AiDraft, AiIssue } from "@/lib/types";
import type { AiKey } from "@/i18n/ai";

type T = (key: AiKey, vars?: Record<string, string | number>) => string;

/** Field names as the user knows them. */
const FIELD_KEY: Record<string, AiKey> = {
  event: "ai.f.event",
  client: "ai.f.client",
  vendor: "ai.f.vendor",
  category: "ai.f.category",
  amount: "ai.f.amount",
  date: "ai.f.date",
  invoice_date: "ai.f.date",
  name: "ai.f.name",
  to_account: "ai.f.account",
  account: "ai.f.account",
  invoice_number: "ai.f.invoice",
  gstin: "ai.f.gstin",
  tax: "ai.f.tax",
  tax_amount: "ai.f.tax",
  vendor_name: "ai.f.vendor",
  total_amount: "ai.f.amount",
};

export const fieldLabel = (t: T, field: string) =>
  FIELD_KEY[field] ? t(FIELD_KEY[field]).toLowerCase() : field.replaceAll("_", " ");

const KNOWN = new Set<string>([
  "ambiguous", "not_found", "suggested", "inferred", "new", "similar", "future", "duplicate",
  "duplicate_file", "uncertain", "invalid_gstin", "heard_amount", "state", "forbidden",
]);

/**
 * The issue in the UI language. The server's English `message` (also what the model reads)
 * is the fallback for anything without a template, so nothing is ever left blank.
 */
export function issueText(t: T, i: AiIssue): string {
  const p = { ...(i.params ?? {}), field: fieldLabel(t, i.field) } as Record<string, string>;
  if (i.code === "missing" || i.code === "invalid") {
    const k = `ai.issue.${i.code}.${i.field}` as AiKey;
    const s = t(k);
    return s === k ? i.message : s;
  }
  if (i.code === "open_bill" && p.side && p.due) return t(`ai.issue.open_bill.${p.side}` as AiKey, p);
  if (i.code === "advance" && p.side && p.amount) return t(`ai.issue.advance.${p.side}` as AiKey, p);
  if (i.code === "not_found" && i.field === "transaction") return t("ai.issue.not_found.transaction");
  if (i.code === "future" && p.date) p.date = p.date.split("-").reverse().join("/");
  if (!KNOWN.has(i.code)) return i.message;
  const needs = { ambiguous: "names", not_found: "query", suggested: "match", inferred: "match", new: "name", similar: "name", invalid_gstin: "gstin", heard_amount: "heard", future: "date" } as Record<string, string>;
  if (needs[i.code] && !p[needs[i.code]]) return i.message; // older draft without params
  return t(`ai.issue.${i.code}` as AiKey, p);
}

export function choiceText(t: T, i: AiIssue, c: AiCandidate): string {
  const side = i.params?.side;
  if (i.code === "open_bill" && side && (c.id === "bill_payment" || c.id === "new_expense")) {
    return t(`ai.choice.${c.id}.${side}` as AiKey);
  }
  return c.name;
}

/** Card title from the payload, so it follows the UI language (names stay as entered). */
export function draftTitle(t: T, d: AiDraft): string {
  const p = d.payload;
  const name = (n: string | undefined) => (n ? n.replace(/ \(new\)$/, ` (${t("ai.new")})`) : n);
  if (d.kind === "transaction") {
    const kind = typeof p.kind === "string" ? t(`ai.kind.${p.kind}` as AiKey) : "";
    const bits = [kind];
    if (typeof p.amount_paise === "number") bits.push(formatINR(p.amount_paise));
    for (const f of ["category", "vendor", "client", "event"] as const) {
      const n = name(d.names[f]);
      if (n) bits.push(n);
    }
    return bits.join(" · ");
  }
  if (d.kind === "event_create" || d.kind === "client_create" || d.kind === "vendor_create") {
    return `${t(`ai.title.${d.kind}` as AiKey)} · ${String(p.name ?? "")}`;
  }
  if (d.kind === "event_update") return `${t("ai.title.event_update")} · ${d.names.event ?? ""}`;
  if (d.kind === "budget") {
    const amt = typeof p.amount_paise === "number" ? formatINR(p.amount_paise) : "";
    return `${t("ai.title.budget")} · ${d.names.event ?? ""} · ${d.names.category ?? ""} ${amt}`.trim();
  }
  return d.title;
}
