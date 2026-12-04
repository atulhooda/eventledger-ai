# Engageo — event accounts

Accounting, expenditure tracking and event management for Indian event-management businesses. Spec name: "EventLedger AI". The product is branded **Engageo**, and the name is configurable.

The interface stays simple: Money In and Money Out, Money to Receive and Money to Pay, and a profit figure for each event. Underneath it is a strict double-entry ledger. Every confirmed entry posts one balanced journal entry. Posted entries are never edited. Corrections are made as reversals, and advances are never counted as revenue or expense.

| | |
|---|---|
| Frontend | Next.js 16 (App Router, TS), Tailwind v4, Radix Dialog, TanStack Query, Recharts, Framer Motion, Lucide |
| Backend | FastAPI, SQLAlchemy 2, Alembic, Pydantic v2, PostgreSQL |
| Auth / storage | Supabase Auth (JWT verified server-side); Supabase Storage (Phase 2) |
| AI (Phase 2) | Sarvam `saaras:v4` STT, `bulbul:v4-flash` TTS, Gemini `gemini-3.8-flash` (all configurable) |

See **PLAN.md** for the roadmap, posting rules and progress checklist.

## Run locally

Prerequisites: Python 3.12+ with [uv](https://docs.astral.sh/uv/), Node 22+ with pnpm, and PostgreSQL 16.

```bash
# 1. Databases (this machine's Homebrew PG runs on port 5433)
createdb -h 127.0.0.1 -p 5433 eventledger_dev
createdb -h 127.0.0.1 -p 5433 eventledger_test

# 2. Backend
cd backend
cp ../.env.example .env          # then trim the frontend section and fill in values
uv sync
uv run alembic upgrade head
uv run python -m scripts.seed    # fictional demo business; --reset to recreate it
uv run uvicorn app.main:app --reload --port 8000

# 3. Frontend
cd ../frontend
cp ../.env.example .env.local    # keep only the NEXT_PUBLIC_* lines
pnpm install
pnpm dev                          # http://localhost:3000
```

With `AUTH_MODE=dev` (the default locally), the sign-in page offers three demo users: Owner, Manager and Accountant. This is a **development mock**. The backend refuses to start with it when `ENVIRONMENT=production`.

### Checks

```bash
cd backend  && uv run pytest && uv run ruff check . && uv run mypy app
cd frontend && pnpm test && pnpm typecheck && pnpm lint && pnpm build
```

## Deploy

- **Database:** Supabase Postgres. Set `DATABASE_URL` to the pooled connection string. `postgres://` URLs are converted to the psycopg driver automatically.
- **Backend:** Railway (or any container host). The start command in `backend/railway.json` and `backend/Procfile` runs migrations first. Set `ENVIRONMENT=production`, `AUTH_MODE=supabase` and `SUPABASE_URL`. JWTs are verified against the project's JWKS. A legacy HS256 project can set `SUPABASE_JWT_SECRET` instead. Also set `CORS_ORIGINS` to the Vercel URL.
- **Frontend:** Vercel with root directory `frontend`. Set `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_AUTH_MODE=supabase`, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- **Secrets:** the Sarvam, Gemini and service-role keys stay in the backend environment only.
- **Demo data:** the demo business lives in its own organisation flagged `is_demo`. The seed script refuses to run in production.
- **Branding:** to swap in the official logo, put the file at `frontend/public/engageo-logo.svg` and set `NEXT_PUBLIC_LOGO_URL=/engageo-logo.svg`.
