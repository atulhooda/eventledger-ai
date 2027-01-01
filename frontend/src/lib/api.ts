"use client";

/** Typed client for the Engageo API. All requests go through `request()`. */

import type {
  AiConfirmResult,
  AiConversation,
  AiConversationListItem,
  AiDailyReview,
  AiDraft,
  AiLanguage,
  AiMode,
  AiReceiptResult,
  AiStatus,
  AiTurn,
  AiUsage,
  Account,
  AccountSum,
  Category,
  Client,
  Dashboard,
  EventDetail,
  EventItem,
  JournalEntryView,
  Me,
  Member,
  MonthPoint,
  CategoryAmount,
  MoneyAccountBalance,
  Org,
  OutstandingRow,
  Statement,
  Task,
  Txn,
  TxnInput,
  TxnPage,
  Vendor,
  ClientDoc,
  DocInput,
  DocKind,
  DocStatus,
  DocSummary,
  ExpenditureLine,
  TxnAttachment,
  EventClosing,
} from "./types";

/**
 * API origin. NEXT_PUBLIC_API_URL wins when set. Otherwise `next dev` talks to the separate
 * FastAPI dev server on localhost:8000, and the built app (a static export) uses its own
 * origin, because the FastAPI backend serves both the pages and /api (STATIC_DIR). This holds
 * on any host and port, localhost included.
 */
const BASE = (
  process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === "development" ? "http://localhost:8000" : "")
).replace(/\/$/, "");

export class ApiError extends Error {
  // Plain fields, not constructor parameter properties, so `node --test` can load this file.
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Session = { token: string | null; orgId: string | null };
let session: Session = { token: null, orgId: null };
let onUnauthorized: (() => void) | null = null;

export function setSession(s: Partial<Session>) {
  session = { ...session, ...s };
}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

type Query = Record<string, string | number | boolean | null | undefined | string[]>;

function qs(q?: Query): string {
  if (!q) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
    else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

export async function request<T>(
  method: string,
  path: string,
  opts: { body?: unknown; query?: Query; headers?: Record<string, string> } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...opts.headers };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (session.orgId) headers["X-Org-Id"] = session.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/v1${path}${qs(opts.query)}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "network", "Cannot reach the server. Check your internet connection.");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.();
    const err = data?.error;
    throw new ApiError(res.status, err?.code ?? "error", err?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { ...extra };
  if (session.token) h.Authorization = `Bearer ${session.token}`;
  if (session.orgId) h["X-Org-Id"] = session.orgId;
  return h;
}

async function fail(res: Response): Promise<never> {
  const data = await res.json().catch(() => null);
  if (res.status === 401) onUnauthorized?.();
  const err = data?.error;
  throw new ApiError(res.status, err?.code ?? "error", err?.message ?? `Request failed (${res.status})`);
}

/** Multipart upload (audio, receipts). The browser sets the multipart boundary itself. */
async function postForm<T>(
  path: string,
  form: FormData,
  opts: { headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/v1${path}`, {
      method: "POST",
      headers: authHeaders(opts.headers),
      body: form,
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "network", "Cannot reach the server. Check your internet connection.");
  }
  if (!res.ok) return fail(res);
  return (await res.json()) as T;
}

/** A binary response (TTS audio, stored documents). */
async function getBlob(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers: authHeaders(body !== undefined ? { "Content-Type": "application/json" } : undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "network", "Cannot reach the server. Check your internet connection.");
  }
  if (!res.ok) return fail(res);
  return res.blob();
}

/**
 * Tag for every API path with a value in it: apiPath`/events/${id}`. Each value is
 * percent-encoded, so "?" and "#" cannot start a query or fragment. That is not enough on its
 * own: the server decodes %2F before it routes, and the browser resolves "." and ".." segments
 * (even as %2E). So a value that is empty, "." or "..", or that contains "/" or "\", throws
 * here and no request is sent. Every path parameter in the API is a UUID, so no real id is
 * refused. The pages' isUuid checks on ids taken from a link (?id=, ?open=) are the main guard;
 * this is the backstop for any id that reaches an API call without one.
 */
export function apiPath(strings: TemplateStringsArray, ...values: string[]): string {
  return strings.reduce((out, part, i) => out + part + (i < values.length ? pathSegment(values[i]) : ""), "");
}

function pathSegment(value: string): string {
  if (value === "" || value === "." || value === ".." || /[/\\]/.test(value)) {
    throw new ApiError(400, "invalid_id", "This link is not valid.");
  }
  return encodeURIComponent(value);
}

const get = <T,>(path: string, query?: Query) => request<T>("GET", path, { query });
const post = <T,>(path: string, body?: unknown, headers?: Record<string, string>) =>
  request<T>("POST", path, { body: body ?? {}, headers });
const patch = <T,>(path: string, body: unknown) => request<T>("PATCH", path, { body });
const put = <T,>(path: string, body: unknown) => request<T>("PUT", path, { body });
const del = (path: string) => request<void>("DELETE", path);

export function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const api = {
  me: () => get<Me>("/me"),
  login: (username: string, password: string) =>
    request<{ access_token: string; expires_at: string }>("POST", "/auth/login", { body: { username, password } }),
  patchMe: (b: Partial<Pick<Me, "full_name" | "preferred_language">>) => patch<Me>("/me", b),
  createOrg: (b: Partial<Org> & { name: string }) => post<Org>("/orgs", b),
  org: () => get<Org>("/org"),
  patchOrg: (b: Partial<Org>) => patch<Org>("/org", b),
  orgLogo: () => get<{ data_url: string | null }>("/org/logo"),
  putOrgLogo: (dataUrl: string) => put<{ data_url: string | null }>("/org/logo", { data_url: dataUrl }),
  deleteOrgLogo: () => del("/org/logo"),
  members: () => get<Member[]>("/org/members"),
  addMember: (b: { email: string; role: string }) => post<Member>("/org/members", b),
  removeMember: (userId: string) => del(apiPath`/org/members/${userId}`),

  accounts: (moneyOnly = false) => get<Account[]>("/accounts", { money_only: moneyOnly }),
  addMoneyAccount: (b: {
    name: string;
    subtype: "cash" | "bank";
    bank_name?: string | null;
    account_number_last4?: string | null;
  }) => post<Account>("/accounts/money", b),
  patchAccount: (id: string, b: Partial<Account>) => patch<Account>(apiPath`/accounts/${id}`, b),
  accountLedger: (id: string, q?: Query) =>
    get<{
      account: Account;
      opening_paise: number;
      closing_paise: number;
      rows: {
        entry_id: string;
        date: string;
        narration: string;
        voucher_type: string;
        source_txn_id: string | null;
        debit_paise: number;
        credit_paise: number;
        balance_paise: number;
        is_reversal: boolean;
      }[];
    }>(apiPath`/accounts/${id}/ledger`, q),

  categories: (kind?: "expense" | "income", includeInactive = false) =>
    get<Category[]>("/categories", { kind, include_inactive: includeInactive }),
  addCategory: (b: { name: string; kind: "expense" | "income" }) => post<Category>("/categories", b),
  patchCategory: (id: string, b: { name?: string; is_active?: boolean }) =>
    patch<Category>(apiPath`/categories/${id}`, b),

  clients: (q?: Query) => get<Client[]>("/clients", q),
  client: (id: string) => get<Client>(apiPath`/clients/${id}`),
  createClient: (b: Partial<Client> & { name: string }) => post<Client>("/clients", b),
  patchClient: (id: string, b: Partial<Client>) => patch<Client>(apiPath`/clients/${id}`, b),
  deleteClient: (id: string) => del(apiPath`/clients/${id}`),
  clientStatement: (id: string) => get<Statement>(apiPath`/clients/${id}/statement`),
  clientEvents: (id: string) => get<EventItem[]>(apiPath`/clients/${id}/events`),

  vendors: (q?: Query) => get<Vendor[]>("/vendors", q),
  vendor: (id: string) => get<Vendor>(apiPath`/vendors/${id}`),
  createVendor: (b: Partial<Vendor> & { name: string }) => post<Vendor>("/vendors", b),
  patchVendor: (id: string, b: Partial<Vendor>) => patch<Vendor>(apiPath`/vendors/${id}`, b),
  deleteVendor: (id: string) => del(apiPath`/vendors/${id}`),
  vendorStatement: (id: string) => get<Statement>(apiPath`/vendors/${id}/statement`),

  events: (q?: Query) => get<EventItem[]>("/events", q),
  event: (id: string) => get<EventDetail>(apiPath`/events/${id}`),
  createEvent: (b: Record<string, unknown>) => post<EventDetail>("/events", b),
  patchEvent: (id: string, b: Record<string, unknown>) => patch<EventDetail>(apiPath`/events/${id}`, b),
  deleteEvent: (id: string) => del(apiPath`/events/${id}`),
  putBudgets: (id: string, lines: { category_id: string; amount_paise: number }[], syncTotal = true) =>
    put<EventDetail>(apiPath`/events/${id}/budgets`, { lines, sync_total: syncTotal }),
  addTask: (eventId: string, b: { title: string; due_date?: string | null; assignee_name?: string | null }) =>
    post<Task>(apiPath`/events/${eventId}/tasks`, b),
  patchTask: (id: string, b: Partial<Task>) => patch<Task>(apiPath`/events/tasks/${id}`, b),
  deleteTask: (id: string) => del(apiPath`/events/tasks/${id}`),

  transactions: (q?: Query) => get<TxnPage>("/transactions", q),
  transaction: (id: string) => get<Txn>(apiPath`/transactions/${id}`),
  createTransaction: (b: TxnInput, idempotencyKey: string) =>
    post<Txn>("/transactions", b, { "Idempotency-Key": idempotencyKey }),
  patchTransaction: (id: string, b: Partial<TxnInput>) => patch<Txn>(apiPath`/transactions/${id}`, b),
  deleteTransaction: (id: string) => del(apiPath`/transactions/${id}`),
  confirmTransaction: (id: string) => post<Txn>(apiPath`/transactions/${id}/confirm`),
  reverseTransaction: (id: string, reason: string) => post<Txn>(apiPath`/transactions/${id}/reverse`, { reason }),
  correctTransaction: (id: string, reason: string, data: TxnInput) =>
    post<Txn>(apiPath`/transactions/${id}/correct`, { reason, data }),
  transactionJournal: (id: string) => get<JournalEntryView[]>(apiPath`/transactions/${id}/journal`),
  openBills: (q: { kind: "income" | "expense"; client_id?: string; vendor_id?: string }) =>
    get<Txn[]>("/transactions/open-bills", q),
  bulkTransactions: (items: TxnInput[], batchKey: string) =>
    post<{ created: number; items: Txn[] }>("/transactions/bulk", { items, batch_key: batchKey }),

  dashboard: (q?: Query) => get<Dashboard>("/dashboard", q),
  trialBalance: (q?: Query) =>
    get<{
      as_of: string;
      rows: (AccountSum & { closing_debit_paise: number; closing_credit_paise: number })[];
      total_debit_paise: number;
      total_credit_paise: number;
      balanced: boolean;
    }>("/reports/trial-balance", q),
  profitLoss: (q?: Query) =>
    get<{
      date_from: string;
      date_to: string;
      income: AccountSum[];
      expenses: AccountSum[];
      total_income_paise: number;
      total_expenses_paise: number;
      net_profit_paise: number;
      margin_bp: number | null;
    }>("/reports/profit-loss", q),
  balanceSheet: (q?: Query) =>
    get<{
      as_of: string;
      assets: AccountSum[];
      liabilities: AccountSum[];
      equity: AccountSum[];
      current_profit_paise: number;
      total_assets_paise: number;
      total_liabilities_paise: number;
      total_equity_paise: number;
      balanced: boolean;
    }>("/reports/balance-sheet", q),
  cashFlow: (q?: Query) =>
    get<{
      date_from: string;
      date_to: string;
      opening_paise: number;
      inflows: { label: string; amount_paise: number }[];
      outflows: { label: string; amount_paise: number }[];
      total_in_paise: number;
      total_out_paise: number;
      net_paise: number;
      closing_paise: number;
      reconciles: boolean;
    }>("/reports/cash-flow", q),
  categoryReport: (q?: Query) => get<CategoryAmount[]>("/reports/categories", q),
  partyReport: (q?: Query) =>
    get<{ party_id: string; name: string; amount_paise: number; event_count: number }[]>("/reports/parties", q),
  outstanding: (side: "receivable" | "payable") =>
    get<{
      side: string;
      rows: OutstandingRow[];
      total_paise: number;
      ageing: Record<string, number>;
      advances: { party_id: string; name: string; amount_paise: number }[];
      total_advances_paise: number;
    }>("/reports/outstanding", { side }),
  eventReport: (q?: Query) => get<EventItem[]>("/reports/events", q),
  monthly: (q?: Query) => get<MonthPoint[]>("/reports/monthly", q),
  moneyAccounts: () => get<MoneyAccountBalance[]>("/reports/money-accounts"),

  ai: {
    status: () => get<AiStatus>("/ai/status"),
    conversations: () => get<AiConversationListItem[]>("/ai/conversations"),
    createConversation: (mode: AiMode = "chat") => post<AiConversation>("/ai/conversations", { mode }),
    conversation: (id: string) => get<AiConversation>(apiPath`/ai/conversations/${id}`),
    deleteConversation: (id: string) => del(apiPath`/ai/conversations/${id}`),
    send: (
      id: string,
      b: { text: string; language: AiLanguage; page_event_id?: string | null; mode?: AiMode | null },
      idempotencyKey: string,
    ) =>
      post<AiTurn>(
        apiPath`/ai/conversations/${id}/messages`,
        { ...b, page_event_id: b.page_event_id || null },
        { "Idempotency-Key": idempotencyKey },
      ),
    voice: (
      id: string,
      audio: Blob,
      b: { language: AiLanguage; page_event_id?: string | null; mode?: AiMode | null },
      idempotencyKey: string,
      signal?: AbortSignal,
    ) => {
      const f = new FormData();
      f.append("audio", audio, "speech.wav");
      f.append("language", b.language);
      if (b.page_event_id) f.append("page_event_id", b.page_event_id);
      if (b.mode) f.append("mode", b.mode);
      return postForm<AiTurn>(apiPath`/ai/conversations/${id}/voice`, f, {
        headers: { "Idempotency-Key": idempotencyKey },
        signal,
      });
    },
    tts: (b: { text: string; language: AiLanguage; conversation_id?: string | null }, signal?: AbortSignal) =>
      getBlob("POST", "/ai/tts", b, signal),
    drafts: (q?: { status?: "open" | "all"; conversation_id?: string }) => get<AiDraft[]>("/ai/drafts", q),
    patchDraft: (id: string, version: number, changes: Record<string, unknown>) =>
      patch<AiDraft>(apiPath`/ai/drafts/${id}`, { version, changes }),
    confirm: (items: { id: string; version: number }[]) => post<AiConfirmResult>("/ai/drafts/confirm", { items }),
    cancelDraft: (id: string) => post<AiDraft>(apiPath`/ai/drafts/${id}/cancel`),
    scanReceipt: (file: File, eventId?: string | null) => {
      const f = new FormData();
      f.append("file", file, file.name);
      if (eventId) f.append("event_id", eventId);
      return postForm<AiReceiptResult>("/ai/receipts", f);
    },
    documentFile: (id: string) => getBlob("GET", apiPath`/ai/documents/${id}/file`),
    documentsForTxn: (txnId: string) =>
      get<{ id: string; filename: string; content_type: string }[]>(apiPath`/ai/documents/by-transaction/${txnId}`),
    dailyReview: (on?: string) => get<AiDailyReview>("/ai/daily-review", { on }),
    usage: (q?: { date_from?: string; date_to?: string }) => get<AiUsage>("/ai/usage", q),
  },

  // Transaction attachments (screenshots, bills). Work without the AI.
  attachToTxn: (txnId: string, file: File) => {
    const f = new FormData();
    f.append("file", file, file.name);
    return postForm<TxnAttachment>(apiPath`/transactions/${txnId}/attachments`, f);
  },
  detachFromTxn: (txnId: string, docId: string) => del(apiPath`/transactions/${txnId}/attachments/${docId}`),

  // Quotations & work orders (documents only; never posted to the books).
  documents: (q?: { kind?: DocKind; status?: DocStatus; client_id?: string; event_id?: string }) =>
    get<DocSummary[]>("/documents", q),
  document: (id: string) => get<ClientDoc>(apiPath`/documents/${id}`),
  createDocument: (b: DocInput, idemKey: string) => post<ClientDoc>("/documents", b, { "Idempotency-Key": idemKey }),
  patchDocument: (id: string, b: Partial<DocInput> & { clear_event?: boolean; clear_client?: boolean; clear_valid_until?: boolean }) =>
    patch<ClientDoc>(apiPath`/documents/${id}`, b),
  setDocumentStatus: (id: string, status: DocStatus, applyToEvent = false) =>
    post<ClientDoc>(apiPath`/documents/${id}/status`, { status, apply_to_event: applyToEvent }),
  duplicateDocument: (id: string, kind?: DocKind) => post<ClientDoc>(apiPath`/documents/${id}/duplicate`, kind ? { kind } : {}),
  deleteDocument: (id: string) => del(apiPath`/documents/${id}`),
  eventClosing: (eventId: string) => get<EventClosing>(apiPath`/events/${eventId}/closing`),
  expenditureLines: (eventId: string, group: "category" | "item") =>
    get<ExpenditureLine[]>(apiPath`/events/${eventId}/expenditure-lines`, { group }),
};
