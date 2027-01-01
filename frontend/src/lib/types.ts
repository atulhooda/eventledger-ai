// Mirrors backend Pydantic schemas (backend/app/schemas). Money fields are integer paise.

export type UUID = string;
export type Role = "owner" | "manager" | "accountant";
export type Lang = "en" | "hi" | "mr";

export interface Org {
  id: UUID;
  name: string;
  legal_name: string | null;
  gstin: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  gst_registered: boolean;
  default_language: Lang;
  fy_start_month: number;
  is_demo: boolean;
  has_logo?: boolean;
}

export interface Me {
  id: UUID;
  email: string;
  full_name: string | null;
  preferred_language: Lang;
  memberships: { org: Org; role: Role }[];
}

export interface Member {
  user_id: UUID;
  email: string;
  full_name: string | null;
  role: Role;
}

export interface Account {
  id: UUID;
  code: string;
  name: string;
  type: "asset" | "liability" | "equity" | "income" | "expense";
  subtype: string | null;
  system_key: string | null;
  is_money_account: boolean;
  is_active: boolean;
  bank_name: string | null;
  account_number_last4: string | null;
  balance_paise: number;
}

export interface Category {
  id: UUID;
  name: string;
  kind: "expense" | "income";
  icon: string | null;
  is_default: boolean;
  is_active: boolean;
  account_id: UUID;
}

export interface Client {
  id: UUID;
  name: string;
  aliases: string[];
  phone: string | null;
  email: string | null;
  company: string | null;
  address: string | null;
  city: string | null;
  gstin: string | null;
  source: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  receivable_paise: number;
  advance_paise: number;
  total_business_paise: number;
  event_count: number;
}

export const VENDOR_CATEGORIES = [
  "caterer",
  "decorator",
  "photographer",
  "videographer",
  "venue",
  "dj_sound",
  "lighting",
  "transport",
  "freelancer",
  "labour",
  "equipment",
  "entertainment",
  "other",
] as const;
export type VendorCategory = (typeof VENDOR_CATEGORIES)[number];

export interface Vendor {
  id: UUID;
  name: string;
  aliases: string[];
  service_category: VendorCategory;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  gstin: string | null;
  pan: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  bank_ifsc: string | null;
  upi_id: string | null;
  agreed_rates: string | null;
  performance_notes: string | null;
  rating: number | null;
  is_active: boolean;
  created_at: string;
  payable_paise: number;
  advance_paise: number;
  total_spent_paise: number;
  event_count: number;
}

export interface StatementRow {
  txn_id: UUID;
  date: string;
  kind: TxnKind;
  description: string;
  event_name: string | null;
  charged_paise: number;
  settled_paise: number;
  balance_paise: number;
  is_reversal: boolean;
}

export interface Statement {
  party_id: UUID;
  party_name: string;
  rows: StatementRow[];
  total_charged_paise: number;
  total_settled_paise: number;
  balance_paise: number;
}

export const EVENT_STATUSES = [
  "enquiry",
  "discussion",
  "quotation_sent",
  "negotiation",
  "confirmed",
  "planning",
  "upcoming",
  "ongoing",
  "completed",
  "cancelled",
] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];
export const EVENT_TYPES = [
  "wedding",
  "corporate",
  "birthday",
  "exhibition",
  "concert",
  "conference",
  "private",
  "other",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type Alert = "none" | "warning" | "over";

export interface EventFinancials {
  contract_value_paise: number;
  budget_paise: number;
  revenue_paise: number;
  expenses_paise: number;
  profit_paise: number;
  margin_bp: number | null;
  expected_profit_paise: number;
  cash_received_paise: number;
  cash_paid_paise: number;
  remaining_from_client_paise: number;
  receivable_paise: number;
  client_advance_paise: number;
  payable_paise: number;
  vendor_advance_paise: number;
  budget_used_bp: number | null;
  budget_alert: Alert;
}

export interface EventItem {
  id: UUID;
  name: string;
  aliases: string[];
  event_type: EventType;
  status: EventStatus;
  client_id: UUID | null;
  client_name: string | null;
  start_date: string | null;
  end_date: string | null;
  venue: string | null;
  city: string | null;
  guest_count: number | null;
  contract_value_paise: number;
  budget_paise: number;
  notes: string | null;
  created_at: string;
  financials: EventFinancials | null;
}

export interface BudgetLine {
  category_id: UUID;
  category_name: string;
  budget_paise: number;
  actual_paise: number;
  used_bp: number | null;
  alert: Alert;
}

export interface Task {
  id: UUID;
  title: string;
  due_date: string | null;
  assignee_name: string | null;
  is_done: boolean;
  sort_order: number;
}

export interface EventDetail extends EventItem {
  budgets: BudgetLine[];
  tasks: Task[];
}

export type TxnKind =
  | "expense"
  | "income"
  | "payment_in"
  | "payment_out"
  | "advance_adjust_in"
  | "advance_adjust_out"
  | "transfer"
  | "refund_out"
  | "refund_in"
  | "opening_balance";
export type PaymentMethod = "cash" | "upi" | "bank_transfer" | "cheque" | "card" | "other";
export const PAYMENT_METHODS: PaymentMethod[] = ["cash", "upi", "bank_transfer", "cheque", "card", "other"];

export interface Allocation {
  id?: UUID;
  payment_txn_id?: UUID;
  target_txn_id: UUID;
  amount_paise: number;
}

export interface Txn {
  id: UUID;
  kind: TxnKind;
  status: "draft" | "confirmed" | "reversed";
  txn_date: string;
  due_date: string | null;
  amount_paise: number;
  tax_paise: number;
  upfront_paid_paise: number;
  category_id: UUID | null;
  event_id: UUID | null;
  client_id: UUID | null;
  vendor_id: UUID | null;
  money_account_id: UUID | null;
  to_money_account_id: UUID | null;
  payment_method: PaymentMethod | null;
  reference: string | null;
  gstin: string | null;
  invoice_number: string | null;
  description: string | null;
  notes: string | null;
  source: string;
  journal_entry_id: UUID | null;
  reversal_entry_id: UUID | null;
  reversal_reason: string | null;
  corrects_id: UUID | null;
  created_at: string;
  confirmed_at: string | null;
  category_name: string | null;
  event_name: string | null;
  client_name: string | null;
  vendor_name: string | null;
  money_account_name: string | null;
  to_money_account_name: string | null;
  settled_paise: number | null;
  outstanding_paise: number | null;
  allocations: Allocation[];
  possible_duplicates: UUID[];
}

export interface TxnInput {
  kind: TxnKind;
  status?: "draft" | "confirmed";
  txn_date?: string | null;
  due_date?: string | null;
  amount_paise: number;
  tax_paise?: number;
  upfront_paid_paise?: number | null;
  category_id?: UUID | null;
  event_id?: UUID | null;
  client_id?: UUID | null;
  vendor_id?: UUID | null;
  money_account_id?: UUID | null;
  to_money_account_id?: UUID | null;
  payment_method?: PaymentMethod | null;
  reference?: string | null;
  invoice_number?: string | null;
  description?: string | null;
  notes?: string | null;
  allocations?: { target_txn_id: UUID; amount_paise: number }[];
}

export interface TxnPage {
  items: Txn[];
  total: number;
  sum_paise: number;
}

export interface JournalEntryView {
  id: UUID;
  date: string;
  voucher_type: string;
  narration: string;
  is_reversal: boolean;
  lines: { account_code: string; account_name: string; debit_paise: number; credit_paise: number }[];
}

export interface MoneyAccountBalance {
  account_id: UUID;
  name: string;
  subtype: "cash" | "bank";
  is_active: boolean;
  balance_paise: number;
}

export interface MonthPoint {
  month: string;
  income_paise: number;
  expenses_paise: number;
  profit_paise: number;
  money_in_paise: number;
  money_out_paise: number;
}

export interface CategoryAmount {
  category_id: UUID;
  name: string;
  amount_paise: number;
  share_bp: number;
}

export interface OutstandingRow {
  txn_id: UUID;
  date: string;
  due_date: string | null;
  party_id: UUID | null;
  party_name: string | null;
  event_name: string | null;
  category_name: string | null;
  description: string | null;
  amount_paise: number;
  outstanding_paise: number;
  days_overdue: number;
}

export interface Dashboard {
  period: { key: string; date_from: string; date_to: string };
  totals: {
    revenue_paise: number;
    expenses_paise: number;
    net_profit_paise: number;
    margin_bp: number | null;
    cash_balance_paise: number;
    bank_balance_paise: number;
    to_receive_paise: number;
    client_advances_paise: number;
    to_pay_paise: number;
    vendor_advances_paise: number;
    active_events: number;
    upcoming_events: number;
    pipeline_events: number;
  };
  money_accounts: MoneyAccountBalance[];
  monthly: MonthPoint[];
  expense_by_category: CategoryAmount[];
  upcoming_events: EventItem[];
  event_profitability: EventItem[];
  recent_transactions: Txn[];
  deadlines: (OutstandingRow & { side: "receive" | "pay"; due: string })[];
  budget_alerts: {
    event_id: UUID;
    event_name: string;
    level: Alert;
    budget_paise: number;
    spent_paise: number;
    used_bp: number | null;
  }[];
}

export interface AccountSum {
  account_id: UUID;
  code: string;
  name: string;
  type: string;
  system_key: string | null;
  debit_paise: number;
  credit_paise: number;
  balance_paise: number;
}

// ---------------------------------------------------------------- AI assistant (Phase 2)

export type AiMode = "chat" | "daily" | "review";
export type AiLanguage = "auto" | Lang;

export interface AiStatus {
  llm: "sarvam" | "gemini" | "offline";
  llm_model: string;
  speech: boolean;
  stt_model: string;
  tts_model: string;
  receipts: boolean;
  max_audio_seconds: number;
  store_voice_recordings: boolean;
  tools: string[];
}

export interface AiCandidate {
  id: string;
  name: string;
  detail?: string | null;
}

export interface AiIssue {
  field: string;
  code: string;
  message: string;
  blocking: boolean;
  candidates?: AiCandidate[];
  /** Values for rendering `message` in the UI language. */
  params?: Record<string, string>;
}

export type AiDraftKind =
  | "transaction"
  | "event_create"
  | "event_update"
  | "budget"
  | "client_create"
  | "vendor_create"
  | "correction";
export type AiDraftStatus = "needs_info" | "ready" | "confirmed" | "cancelled" | "failed";

export interface AiDraft {
  id: string;
  kind: AiDraftKind;
  status: AiDraftStatus;
  version: number;
  source: string;
  batch_id: string | null;
  document_id: string | null;
  title: string;
  payload: Record<string, unknown>;
  names: Partial<Record<"event" | "client" | "vendor" | "category" | "account" | "to_account", string>>;
  issues: AiIssue[];
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string | null;
}

export interface AiOutcome {
  id: string;
  status: "saved" | "already_saved" | "stale" | "needs_info" | "failed" | "not_found" | AiDraftStatus;
  saved: boolean;
  kind?: string;
  message?: string;
  result?: Record<string, unknown>;
}

export type AiCard =
  | { type: "stats"; title: string; items: { label: string; value_paise: number }[]; link?: string }
  | { type: "bars"; title: string; items: { label: string; value_paise: number }[]; link?: string }
  | { type: "table"; title: string; columns: string[]; rows: (string | number)[][]; links?: (string | null)[] }
  | { type: "review"; title: string; data: AiDailyReview };

export interface AiAction {
  type: "navigate";
  path: string;
  label: string;
}

export interface AiMessagePayload {
  source?: "text" | "voice";
  stt?: { language_code?: string; audio_ms?: number; latency_ms?: number };
  language?: string;
  provider?: string;
  fallback?: boolean;
  cards?: AiCard[];
  actions?: AiAction[];
  drafts?: AiDraft[];
  awaiting?: { id: string; version: number }[];
  outcomes?: AiOutcome[];
  confirmed_by?: string;
  mode?: AiMode;
}

export interface AiMessage {
  id: string;
  seq: number;
  role: "user" | "assistant";
  text: string;
  payload: AiMessagePayload;
  created_at: string | null;
}

export interface AiConversation {
  id: string;
  mode: AiMode;
  title: string | null;
  messages: AiMessage[];
  open_drafts: AiDraft[];
  awaiting?: { id: string; version: number }[];
}

export interface AiConversationListItem {
  id: string;
  mode: AiMode;
  title: string | null;
  updated_at: string;
}

export interface AiTurn {
  conversation_id: string;
  user_message: AiMessage;
  message: AiMessage;
  open_drafts: AiDraft[];
  awaiting: { id: string; version: number }[];
  transcript?: string;
}

export interface AiConfirmResult {
  outcomes: AiOutcome[];
  saved: number;
  drafts: AiDraft[];
}

export interface AiDailyReview {
  date: string;
  income: { count: number; total_paise: number; total: string };
  expenses: { count: number; total_paise: number; total: string };
  payments_received: { count: number; total_paise: number; total: string };
  payments_made: { count: number; total_paise: number; total: string };
  to_receive_this_week: { count: number; total_paise: number; total: string };
  to_pay_this_week: { count: number; total_paise: number; total: string };
  upcoming_events: { name: string; id: string; date: string }[];
  budget_warnings: { event: string; id: string; alert: string; used: string }[];
  draft_entries: number;
  pending_ai_drafts: number;
}

export interface AiReceiptResult {
  document: { id: string; filename: string; duplicate: boolean; content_type: string };
  extracted: Record<string, unknown>;
  draft: AiDraft;
}

export interface AiUsageOp {
  provider: string;
  operation: string;
  requests: number;
  failed: number;
  audio_seconds: number;
  chars: number;
  input_tokens: number;
  output_tokens: number;
  avg_latency_ms: number;
  cost_micro_inr: number;
}

export interface AiUsage {
  date_from: string;
  date_to: string;
  voice_sessions: number;
  turns: number;
  avg_turn_latency_ms: number;
  actions_saved: number;
  actions_failed: number;
  estimated_cost_micro_inr: number;
  operations: AiUsageOp[];
  daily: { date: string; cost_micro_inr: number; requests: number }[];
  pricing: Record<string, string>;
}

// ---------------------------------------------------------------- quotations & work orders

export type DocKind = "quotation" | "work_order";
export type DocStatus = "draft" | "sent" | "accepted" | "rejected";
export const DOC_STATUSES: DocStatus[] = ["draft", "sent", "accepted", "rejected"];

export interface DocLineInput {
  description: string;
  category?: string | null;
  quantity: number | string;
  rate_paise: number;
  gst_rate_bp: number;
  line_date?: string | null;
  bill_no?: string | null;
  venue?: string | null;
  details?: string | null;
  days?: number | string;
}

export interface DocLine {
  id: string;
  line_no: number;
  description: string;
  category: string | null;
  quantity: number;
  rate_paise: number;
  amount_paise: number;
  gst_rate_bp: number;
  tax_paise: number;
  line_date: string | null;
  bill_no: string | null;
  venue: string | null;
  details: string | null;
  days: number;
}

export interface DocSummary {
  id: string;
  kind: DocKind;
  number: string;
  status: DocStatus;
  client_id: string | null;
  client_name: string | null;
  event_id: string | null;
  event_name: string | null;
  doc_date: string;
  valid_until: string | null;
  title: string | null;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  created_at: string;
  updated_at: string;
}

export interface DocParty {
  name: string;
  company?: string | null;
  legal_name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  gstin?: string | null;
}

export interface ClientDoc extends DocSummary {
  venue: string | null;
  event_date: string | null;
  notes: string | null;
  terms: string | null;
  lines: DocLine[];
  business: DocParty;
  client: DocParty | null;
  received_paise: number | null;
}

export interface DocInput {
  kind: DocKind;
  client_id?: string | null;
  event_id?: string | null;
  doc_date?: string | null;
  valid_until?: string | null;
  title?: string | null;
  venue?: string | null;
  notes?: string | null;
  terms?: string | null;
  lines: DocLineInput[];
}

export interface ExpenditureLine {
  description: string;
  category: string | null;
  quantity: number;
  rate_paise: number;
  gst_rate_bp: number;
  line_date: string | null;
  bill_no: string | null;
  venue: string | null;
}

export interface TxnAttachment {
  id: string;
  filename: string;
  content_type: string;
  duplicate?: boolean;
}

// Event closing statement (read-only; changes nothing in the books)
export interface ClosingBill {
  txn_id: string;
  date: string;
  description: string;
  amount_paise: number;
  settled_paise: number;
  pending_paise: number;
}
export interface ClosingPayment {
  txn_id: string;
  date: string;
  kind: "payment_in" | "refund_out";
  amount_paise: number;
  method: PaymentMethod | null;
  reference: string | null;
}
export interface ClosingVendor {
  vendor_id: string | null;
  name: string;
  categories: string[];
  billed_paise: number;
  paid_paise: number;
  pending_paise: number;
}
export interface ClosingCheck {
  key: "billed" | "drafts" | "client_paid" | "vendors_paid";
  ok: boolean;
  amount_paise: number;
  count: number;
}
export interface EventClosing {
  event_id: string;
  event_name: string;
  status: EventStatus;
  client_name: string | null;
  start_date: string | null;
  end_date: string | null;
  venue: string | null;
  contract_value_paise: number;
  billed_paise: number;
  client_billing_paise: number;
  billing_from_contract: boolean;
  vendor_expenses_paise: number;
  received_paise: number;
  pending_from_client_paise: number;
  vendor_paid_paise: number;
  vendor_pending_paise: number;
  profit_paise: number;
  margin_bp: number | null;
  cash_position_paise: number;
  client_bills: ClosingBill[];
  client_payments: ClosingPayment[];
  vendors: ClosingVendor[];
  categories: { name: string; amount_paise: number }[];
  checks: ClosingCheck[];
  ready_to_close: boolean;
}
