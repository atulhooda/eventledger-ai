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

`pnpm test` needs **Node 22** or newer: the tests are TypeScript run by `node --test` directly, which Node 20 cannot do (`ERR_UNKNOWN_FILE_EXTENSION ".ts"`).

### Run as one server locally

Production runs the API and the web app as one process (see Deploy). To try that locally:

```bash
cd frontend && pnpm build                                     # static export into frontend/out
cd ../backend && STATIC_DIR=../frontend/out uv run uvicorn app.main:app --port 8000
# open http://localhost:8000
```

Leave `NEXT_PUBLIC_API_URL` unset for this build: the built pages call their own origin. `pnpm dev` (port 3000, talking to the API on port 8000) stays the way to develop.

## Deploy (one Railway service)

One Docker image (the root `Dockerfile`) serves the API and the web app from the same address. The Next.js app is built as a **static export** (plain HTML, JS and CSS in `frontend/out`). FastAPI serves those files when `STATIC_DIR` is set, which the image does. API routes always win. Paths no API route claims get the web app, and unknown `/api/...` paths keep the JSON 404.

- **Detail pages** live at `/events/view?id=<id>`, `/clients/view?id=<id>` and `/vendors/view?id=<id>`. Old links (`/events/<id>`) get a 307 redirect to the new address.
- **No Next.js server:** rewrites, middleware, route handlers and image optimisation are not available, and `next start` does not run the export.
- **Everything in `frontend/public/`** is public at the site root. Dotfiles are refused, except `.well-known`.
- **API docs** (`/docs`, `/redoc`, `/openapi.json`) are off when `ENVIRONMENT=production`.

### Railway service settings

Railway reads **no `railway.json`** for this service: config-as-code is deprecated, new services cannot use it, and existing files stop being read on **1 January 2027**. Every setting lives in the service's dashboard. (`backend/railway.json`, `backend/Procfile`, `frontend/railway.json` and `vercel.json` belong to the old two-service setup and will be removed in a cleanup PR.)

| Setting | Value |
|---|---|
| Root Directory | `/` (the repo root) |
| Builder | Dockerfile (Railway picks up the root `Dockerfile` by itself) |
| Config File path | empty |
| Start Command | **empty**, so the Dockerfile's own command runs: `alembic upgrade head`, then `uvicorn` on `$PORT`. Railway runs a custom start command without a shell, so the old `alembic upgrade head && uvicorn ...` line crashes here. |
| Healthcheck path | `/health` (it also checks the database); timeout 300 s |
| Restart policy | On failure |
| Watch Paths | empty, or `/Dockerfile`, `/.dockerignore`, `/backend/**`, `/frontend/**`. Left at `/backend/**`, frontend changes never deploy. |

**Build-time variables.** Railway hands service variables to the build. The Dockerfile reads these (`NEXT_PUBLIC_*` values are written into the browser JavaScript, so they are public by design):

- `AUTH_MODE` (`supabase` or `password`), and with `supabase` also `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The pages follow these, so do not also set `NEXT_PUBLIC_AUTH_MODE` or `NEXT_PUBLIC_SUPABASE_*`. If both are set and differ, the build fails.
- `NEXT_PUBLIC_APP_NAME` and `NEXT_PUBLIC_LOGO_URL`: set them explicitly to the name and logo users should see.
- **Never** set `NEXT_PUBLIC_API_URL` (the pages must call their own address) or `STATIC_DIR` (the image sets it).
- The build fails if `SUPABASE_ANON_KEY` is really a secret key (`sb_secret_...`) or a `service_role` key.

**Runtime variables.** `ENVIRONMENT=production`, `DATABASE_URL`, `AUTH_MODE` and its settings (`SUPABASE_URL`, `SUPABASE_JWT_SECRET` for a legacy HS256 project; or `LOGIN_USERNAME`, `LOGIN_PASSWORD`, `LOGIN_USER_ID`, `AUTH_SECRET`), `STORAGE_BACKEND=supabase` with `SUPABASE_SERVICE_ROLE_KEY`, and the AI keys. Secrets are runtime variables only, never build arguments. `CORS_ORIGINS` is not needed for the web app, which is on the same origin.

<!-- CLOUDFLARE-SECTION -->

### Other notes

- **Database:** Supabase Postgres. Set `DATABASE_URL` to the pooled connection string. `postgres://` URLs are converted to the psycopg driver automatically. Migrations run at every start.
- **Supabase Auth** (`AUTH_MODE=supabase`): add the public address to the project's Redirect URLs and Site URL. JWTs are verified against the project's JWKS.
- **Secrets:** the Sarvam, Gemini and service-role keys stay in the backend environment only.
- **Demo data:** the demo business lives in its own organisation flagged `is_demo`. The seed script refuses to run in production.
- **Branding:** to swap in the official logo, put the file at `frontend/public/engageo-logo.svg` and set `NEXT_PUBLIC_LOGO_URL=/engageo-logo.svg`.
- **Build time:** every deploy rebuilds the web app (about 1–2 minutes) and needs npm and Google Fonts reachable.
- **Local image:** `docker build --build-arg AUTH_MODE=dev -t engageo .`; the top of the `Dockerfile` shows how to run it.
