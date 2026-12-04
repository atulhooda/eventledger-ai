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
Phase 2 (migration 0002): ✓ ai_conversations · ✓ ai_messages · ✓ ai_drafts (versioned) · ✓ ai_documents (receipts, SHA-256 per org) · ✓ ai_usage_events.
Later phases: invoices, invoice_items, quotations, bank_statements, bank_statement_lines, reconciliation_records, staff, inventory_items, equipment_bookings, reminders, notifications, financial_years (period locking).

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

### Phase 2 — AI voice assistant
Backend (`backend/app/ai/`, routes under `/api/v1/ai`):
- [x] Provider facts verified 2026-12-04: Gemini `generateContent` (functionDeclarations, functionCall/functionResponse with ids, `thoughtSignature` replayed verbatim, `thinkingLevel`, `responseJsonSchema`, `usageMetadata`); Sarvam STT multipart (`saaras:v4`, `mode`, `language_code=unknown`, `keyterms`, 30 s sync limit); Sarvam TTS (`bulbul:v4-flash`, ≤2,500 chars, base64 audio). All model ids and prices come from env.
- [x] Indian language layer: amounts in words and digits (hazaar/lakh/crore, dedh/dhai/sava/saadhe/paune, Devanagari Hindi and Marathi numerals, 25k/2.5L/1.2 cr), relative dates (kal/काल/parso/udya/weekdays), whole-utterance yes/no in en/hi/mr, cross-script phonetic name matching with schwa deletion
- [x] Tool registry: 22 tools wrapping existing services; Pydantic-validated args; per-role tool lists and permission checks; read tools return deterministic figures plus cards; `navigate` builds allow-listed in-app paths server-side
- [x] Drafts: every write is a versioned draft. Only the user confirms, either through the UI with `(id, version)` or with a whole-utterance "yes" that the server binds to the exact drafts it showed. Any edit invalidates a pending "yes". Posting goes through `transactions.create` / `reverse` / `correct` with idempotency key `ai-{id}-v{version}` and an `ai_confirm` audit log
- [x] Safeguards: open-bill question (a payment against a bill is never a second expense), FIFO auto-allocation, advances kept as liabilities/assets, duplicate detection, ambiguous names asked rather than guessed, role phrases ("decoration wale") resolved through the event's vendors
- [x] Gemini orchestrator with conversation summary folding, plus offline rule-based "basic mode" used when no key is set or Gemini fails (labelled in the UI). Manual accounting never depends on AI
- [x] Sarvam STT (long recordings split at quiet points into ≤28 s chunks) and TTS; raw audio not stored by default (`STORE_VOICE_RECORDINGS=false`)
- [x] Receipt scanning: type sniffing, SHA-256 dedupe, extraction schema, uncertain-field and GSTIN checks, draft that is never auto-posted, original attached to the saved entry; local storage refused in production
- [x] Usage tracking: STT seconds, TTS chars, tokens, latency, failures, saved actions, estimated cost in integer micro-rupees from configurable prices; per-user AI rate limit; conversation retention
- [x] Tests: 66 language unit tests plus 29 API tests (mocked providers), all 27 Phase 1 tests still pass (122 total)

Frontend:
- [x] Typed client (`api.ai.*`), `AssistantProvider` mounted once in the app layout (state survives navigation; event page id passed as context)
- [x] Floating mic on every page (one tap opens and starts listening) and a non-modal drawer that sits beside the page; "AI Assistant" sidebar item and `/assistant` page with history and today's review
- [x] Push-to-talk 16 kHz WAV capture (AudioWorklet, ScriptProcessor fallback) with live waveform; idle/listening/thinking/speaking states; mic permission, no-mic and insecure-context errors explained
- [x] Hands-free mode: energy VAD with adaptive noise floor and pre-roll, end-of-turn on silence, browser echo cancellation, mic gated off while thinking, barge-in only on clearly louder speech while speaking, post-playback guard, numbered turns so stale replies are never spoken, AbortController on cancel
- [x] Review cards: per-draft edit/confirm/discard, Confirm all, blocking questions with candidate chips, uncertain fields highlighted, settlement preview, saved result links
- [x] Modes: Ask, Daily update, Day review; suggestions; language selector (auto/en/hi/mr); voice replies toggle
- [x] Scan bill dialog (file or camera), duplicate warning, view original; attachment shown in transaction detail
- [x] Settings → AI usage (owner): status, sessions, turns, cost, latency, per-service table, daily cost, configured prices
- [x] Transactions page reads `event_id`, `category_id`, `tab`, `q` from the URL; reports page follows `?tab=`
- [x] hi/mr localisation through dictionaries: every screen, form, report, alert and the assistant (~870 keys, en/hi/mr key sets checked equal). Draft questions are rendered from structured `params` on each issue, so they follow the UI language; the English `message` stays for the model. Not localised: CSV headers, backend error texts, data names, `formatDate` output
- [x] Devanagari readability: the letter-spaced mono labels drop their tracking in Hindi and Marathi
- [x] Reports `download=1` auto-export (type-checked; not exercised in a browser)
- [x] Browser walkthrough (headless Chrome, en/hi/mr, basic mode): floating mic → drawer, daily narration → drafts, edit, confirm all, figures question, "usme" follow-up, navigation to filtered transactions, assistant page, AI usage tab, scan dialog. No console errors

Not tested against live services (no keys in this environment). Every provider test uses mocks and is labelled MOCKED:
- Sarvam STT and TTS, Gemini chat/function calling, and Gemini vision receipts have never been called with real credentials. Real-world accuracy on Hinglish and Marathi audio is unmeasured.
- Supabase Storage backend for documents (code path exists, untested).
- Browser audio was checked for build and type safety only; capture, VAD thresholds and echo behaviour need a real microphone test on Chrome, Safari (iOS) and Android.
- Not implemented: Sarvam realtime streaming STT/TTS over WebSocket (would need a backend proxy). Live partial transcripts are therefore not shown; the full transcript appears after each turn.

### Phase 3 — Business automation
- [ ] Quotations → invoices → events conversion, numbering, PDF, credit notes, native share
- [ ] Reminders and notification centre
- [ ] Bank statement import (CSV/XLSX), column mapping, matching, reconciliation
- [ ] Advanced accounting views (ledger drill-down, journal, day book), period locking
- [ ] Calendar and task management (month calendar and per-event checklist done in Phase 1; reminders and a cross-event task board remain)

### Phase 4 — Advanced
- [x] Continuous voice mode (delivered in Phase 2 as hands-free mode)
- [ ] Streaming STT/TTS over Sarvam WebSockets via a backend proxy
- [ ] Inventory, equipment bookings, staff scheduling conflicts, templates
- [ ] AI business insights (facts / forecasts / suggestions clearly labelled), daily summary with TTS
- [ ] Optional integrations

## 5. Open questions for the client
- Is the business GST-registered? This decides whether GST input/output splitting is on by default.
- Does it need multiple bank accounts on day one?
- Will the accountant use Tally? If so, the export format (Tally XML vs Excel) affects Phase 3.
- The original brief was cut off in section 23 (acceptance criteria) after item 1. The remaining criteria need to be supplied.
