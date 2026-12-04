# EventLedger AI — Implementation Plan

Product: an AI-assisted accounting, expenditure and event-management platform for Indian event-management businesses. The name "EventLedger AI" is temporary and comes from configuration (`NEXT_PUBLIC_APP_NAME` / `APP_NAME`).

Guiding rule: **if the user can use WhatsApp, they can use this.** Simple UI on top of a strict double-entry engine.

---

## 1. Architecture

```
frontend/  Next.js (App Router, TS) + Tailwind + shadcn-style components + Recharts + Framer Motion
   │  HTTPS, Bearer JWT (Supabase) + X-Org-Id header
backend/   FastAPI + SQLAlchemy 2 + Alembic + Pydantic v2
   │
PostgreSQL (Supabase in prod, local PG16 in dev)   Supabase Storage (private buckets, signed URLs)
```

- **The API owns all business rules.** The frontend never talks to the database directly. It uses Supabase only for sign-in.
- **The AI layer (Phase 2) calls the same service functions as the REST API** through a fixed tool registry. It never runs SQL and never writes without an explicit user confirmation step.
- **Money** is stored as `BIGINT` paise, and the API carries it as integer paise. Floats are never used.
- **Time**: everything is in Asia/Kolkata. Dates are `DATE`. The Indian financial year runs April to March, and its start month is configurable per org.

## 2. Accounting model (the core invariant)

Every confirmed business transaction posts exactly one balanced journal entry. Posted entries are immutable. A correction is a reversal entry plus a new entry.

| User action (UI label) | Journal posting |
|---|---|
| Expense, fully paid | Dr Expense(category) [+ Dr GST Input] / Cr Cash-or-Bank |
| Expense, not paid (vendor bill) | Dr Expense / Cr Accounts Payable (vendor) |
| Expense, partly paid | Dr Expense / Cr Bank (paid part) + Cr AP (rest) |
| Income, received | Dr Cash-or-Bank / Cr Income(category) [+ Cr GST Output] |
| Income, not received (receivable) | Dr Accounts Receivable (client) / Cr Income |
| Payment from client (Money In) | Dr Bank / Cr AR (allocated part) + Cr **Client Advances** (unallocated part, a liability that is *not revenue*) |
| Payment to vendor (Money Out) | Dr AP (allocated part) + Dr **Vendor Advances** (unallocated part, an asset that is *not expense*) / Cr Bank |
| Adjust client advance against receivable | Dr Client Advances / Cr AR |
| Adjust vendor advance against bill | Dr AP / Cr Vendor Advances |
| Transfer between own accounts | Dr Bank B / Cr Bank A (never revenue) |
| Refund to client | Dr Client Advances / Cr Bank |
| Refund from vendor | Dr Bank / Cr Vendor Advances |
| Opening balance | Dr Bank / Cr Opening Balance Equity |
| Reverse | Mirror entry, linked via `reversal_of_id` |

Enforced by:
- a service-level balance check before insert;
- a **deferred Postgres constraint trigger** that rejects any unbalanced or empty journal entry at commit;
- `CHECK` constraints: one side of each line is zero, and no negative amounts;
- an idempotency key, unique per org, on business transactions;
- settlement through `payment_allocations`, so paying a bill never creates a second expense.

Event = cost centre. Journal lines carry `event_id`, `client_id` and `vendor_id`. Event profit is income-account lines minus expense-account lines for that event. Cash received is tracked separately from revenue.

## 3. Database design (Phase 1 tables; ✓ = in migration 0001)

✓ organizations · ✓ users · ✓ organization_memberships (owner/manager/accountant)
✓ accounts (chart of accounts; `system_key` for control accounts; `is_money_account` for cash/bank)
✓ transaction_categories (expense/income → account)
✓ clients · ✓ vendors · ✓ events · ✓ event_budgets (per category) · ✓ event_tasks
✓ transactions (draft/confirmed/reversed, idempotency) · ✓ payment_allocations
✓ journal_entries · ✓ journal_lines · ✓ audit_logs
Later phases: invoices, invoice_items, quotations, receipts (documents), bank_statements, bank_statement_lines, reconciliation_records, staff, inventory_items, equipment_bookings, reminders, notifications, ai_conversations, ai_messages, ai_action_drafts, financial_years (period locking).

Every business table has `org_id` with an index. Every service lookup is scoped by `org_id`. Cross-references, such as an event's client, are checked to belong to the same org.

## 4. Milestones and progress checklist

### Phase 0 — Foundations
- [x] Repo inspected (empty, greenfield)
- [x] PLAN.md, .env.example, folder structure
- [x] Model identifiers verified against official docs (2026-12-04): Sarvam STT `saaras:v4`, TTS `bulbul:v4-flash`, Gemini `gemini-3.8-flash`. Gemini generateContent body field names still to be confirmed at Phase 2 start.
- [x] Alembic migration 0001 + DB balance trigger
- [x] Seed script with fictional Indian demo data, into a separate demo org flagged `is_demo`

### Phase 1 — Core MVP
- [x] Auth: Supabase JWT verification (JWKS/ES256 or HS256 secret) + clearly-labelled dev-only auth mode
- [x] Business setup (org + default chart of accounts + categories + cash account)
- [x] RBAC (owner / manager / accountant), server-side
- [x] Accounting engine (posting rules above, reversals, allocations, idempotency)
- [x] Transactions: expense, income, client payment, vendor payment, transfer, refund, opening balance, advance adjustment; drafts; search/filter; duplicate warning
- [x] Events: CRUD, statuses, category budgets, budget alerts, profitability, tasks
- [x] Clients and vendors: CRUD, outstanding, advances, statements
- [x] Reports: P&L, balance sheet, trial balance, cash flow, category-wise, event profitability, outstanding receivables/payables, CSV export
- [x] Dashboard API + UI with period filters
- [x] Frontend: all Phase 1 screens wired to the API; data persists
- [x] Tests: accounting invariants, API flows, org isolation, RBAC
- [x] Lint, type check, tests, production build all pass
- [x] Verified in a headless browser (2026-12-04): every Phase 1 screen renders with no console errors, and an expense entered through the UI posts a balanced journal entry. The sidebar has no Invoices, Resources or AI items yet; those arrive with Phases 2 and 3.

Acceptance (Phase 1):
1. A non-technical user can create an event and assign a budget in under three interactions from the event screen.
2. Recording a ₹10,000 paid decoration expense creates a balanced Dr Decoration / Cr Cash entry.
3. A ₹3 lakh client advance shows as *Money to Receive is reduced* and *Client Advances* rises. It is **not** shown as revenue.
4. Paying a ₹50,000 vendor bill in two parts creates one expense and two payments; the bill's outstanding goes 50,000 → 30,000 → 0.
5. A transfer between cash and bank changes neither revenue nor expense.
6. Reversing a confirmed transaction leaves the original entry intact and adds a mirror entry; the trial balance still balances.
7. Repeating a POST with the same `Idempotency-Key` returns the same transaction and does not duplicate it.
8. A user of org A cannot read or reference any record of org B (404).
9. Event example: ₹10L revenue and ₹7.2L expenses show as ₹2.8L profit at 28% margin, with cash received shown separately.
10. Data survives page refresh and server restart.

### Phase 2 — AI (next)
- [ ] Sarvam STT (`POST /speech-to-text`, `saaras:v4`, multipart, 30 s sync limit → chunk or use batch/WS)
- [ ] Gemini function calling through a tool registry → the same services; Pydantic-validated args; permission checks
- [ ] AI action drafts table plus a confirmation state machine (`proposed → awaiting_confirmation → confirmed/cancelled`)
- [ ] Sarvam TTS (`POST /text-to-speech`, `bulbul:v4-flash`, ≤2,500 chars, base64 audio)
- [ ] Indian number and relative-date normaliser (lakh/crore, Hindi and Marathi numerals, "kal", "पिछले महीने"), with unit tests
- [ ] Entity matching (fuzzy client, event and vendor names plus nicknames)
- [ ] Push-to-talk AI workspace, floating mic, text fallback, editable previews
- [ ] Receipt scanning (Gemini multimodal) → draft, review, file-hash duplicate check, private storage
- [ ] Prompt-injection defences: documents and transcripts are treated as data, a tool allow-list, and no write without confirmation

### Phase 3 — Business automation
- [ ] Quotations → invoices → events conversion, numbering, PDF, credit notes, native share
- [ ] Reminders and notification centre
- [ ] Bank statement import (CSV/XLSX), column mapping, matching, reconciliation
- [ ] Advanced accounting views (ledger drill-down, journal, day book), period locking
- [ ] Calendar and task management (month calendar and per-event checklist done in Phase 1; reminders and a cross-event task board remain)

### Phase 4 — Advanced
- [ ] Continuous voice mode (VAD, barge-in, echo protection, stale-response cancellation)
- [ ] Inventory, equipment bookings, staff scheduling conflicts, templates
- [ ] AI business insights (facts / forecasts / suggestions clearly labelled), daily summary with TTS
- [ ] Optional integrations

## 5. Open questions for the client
- Is the business GST-registered? This decides whether GST input/output splitting is on by default.
- Does it need multiple bank accounts on day one?
- Will the accountant use Tally? If so, the export format (Tally XML vs Excel) affects Phase 3.
- The original brief was cut off in section 23 (acceptance criteria) after item 1. The remaining criteria need to be supplied.
