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
