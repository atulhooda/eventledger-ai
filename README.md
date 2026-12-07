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

Prerequisites: Python 3.12+ with [uv](https://docs.astral.sh/uv/), Node 22.18+ with pnpm, and PostgreSQL 16.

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

`pnpm test` needs **Node 22.18 or newer**: the tests are TypeScript run by `node --test` directly, which relies on Node stripping the types by default (from 22.18). Node 20 fails with `ERR_UNKNOWN_FILE_EXTENSION ".ts"`, and so does Node 22 before 22.18 unless you pass `--experimental-strip-types`.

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
- **The image fails closed:** it sets `ENVIRONMENT=production` itself, so a service that forgets the variable gets no API docs, and the dev sign-in mock (also what an unset `AUTH_MODE` means) is refused at start. Production also refuses `STORAGE_BACKEND=local`, which is what an unset `STORAGE_BACKEND` means, so the service **must** set `STORAGE_BACKEND=supabase` (with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`); without it the first deploy stops at start (in `alembic upgrade head`) and never passes `/health`. Only a local run overrides it (see "Local image" below).
- **The start line:** every start logs `engageo starting: environment=... auth_mode=... api_docs=on|off web_app=on|off`, so the deploy logs show which mode is in force (no secrets or URLs are logged).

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

- `AUTH_MODE` (`supabase` or `password`), and with `supabase` also `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The pages follow these, so do not also set `NEXT_PUBLIC_AUTH_MODE`, `NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_ANON_KEY` (an old frontend service may still carry them: remove them). The build compares exactly these three pairs: if `NEXT_PUBLIC_AUTH_MODE` and `AUTH_MODE`, `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_URL`, or `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_ANON_KEY` are both set and differ, it fails (without printing either key). It also fails if `NEXT_PUBLIC_AUTH_MODE` is set without `AUTH_MODE`: the API reads only `AUTH_MODE`.
- `NEXT_PUBLIC_APP_NAME` (falls back to `APP_NAME`, then "Engageo") and `NEXT_PUBLIC_LOGO_URL`: the name and logo users see. They only change the pages, so they are free overrides and never compared with anything.
- **Never** set `NEXT_PUBLIC_API_URL` (the pages must call their own address) or `STATIC_DIR` (the image sets it).
- `SUPABASE_ANON_KEY` must be the publishable key (`sb_publishable_...`) or the legacy `anon` JWT, pasted exactly, without quotes. Anything else fails the build, without printing the value. Only when the build says it looks like a secret or `service_role` key, **rotate that key in Supabase**: it was set where it could reach the browser bundle. When it says the value looks like the anon key with something extra, or a user's token, paste the right key exactly; nothing needs rotating.

**Runtime variables.** `ENVIRONMENT=production` (the image's default; setting it on the service as well does no harm), `DATABASE_URL`, `AUTH_MODE` and its settings (`SUPABASE_URL`, `SUPABASE_JWT_SECRET` for a legacy HS256 project; or `LOGIN_USERNAME`, `LOGIN_PASSWORD`, `LOGIN_USER_ID`, `AUTH_SECRET`), `STORAGE_BACKEND=supabase` (required: unset means `local`, which production refuses at start) with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (needed in **every** `AUTH_MODE`, `password` included: with `STORAGE_BACKEND=supabase` but without these two the service starts, but storing or opening a receipt fails), and the AI keys. Secrets are runtime variables only, never build arguments. `CORS_ORIGINS` is not needed for the web app, which is on the same origin.

**Client IP for rate limits and the login lockout.** The `/api` rate limits and the failed-login lockout count per client IP. On Railway (detected from `RAILWAY_SERVICE_ID` / `RAILWAY_ENVIRONMENT_ID`) that IP is Railway's `X-Real-IP`, or Cloudflare's `CF-Connecting-IP` when `X-Real-IP` is one of Cloudflare's published addresses; a `CF-Connecting-IP` from anywhere else is ignored, and `X-Forwarded-For` is never read, since its first entry is whatever the client sent. IPv6 clients count per /64. Nothing is authorized by this IP; it only decides who shares a limit. The start log line shows which source is in use (`client_ip=railway` or `client_ip=direct`); on Railway it must say `railway`.

- `CLIENT_IP_SOURCE`: `auto` (default; `railway` on Railway, else `direct`), `railway`, or `direct` (the TCP peer: local runs, or a server with no proxy in front).
- `CLOUDFLARE_IP_RANGES`: comma-separated CIDRs that replace the built-in copy of <https://www.cloudflare.com/ips-v4> and <https://www.cloudflare.com/ips-v6> (fetched 2026-12-07). Set it only if Cloudflare adds ranges before the code is updated; a value that is not a CIDR stops the service at start.
- `RATE_LIMIT_PER_MINUTE` (default 120): per client IP for requests without a sign-in token, and per token for requests with one. `RATE_LIMIT_PER_IP_PER_MINUTE` (default 600): the ceiling one IP shares across all its tokens, so made-up tokens cannot dodge the limit. An office behind one IP shares that ceiling; raise it if it is crowded. `RATE_LIMIT_PER_MINUTE=0` turns off the per-IP limit for requests without a token and the per-token limit, but leaves the ceiling; `RATE_LIMIT_PER_IP_PER_MINUTE=0` turns off only the ceiling; both `0` turns off every `/api` limit.

### Behind a Cloudflare custom domain

The service sits behind a **proxied** Cloudflare hostname (`app.example.com` below). It must be the apex or a first-level subdomain: deeper names cannot be proxied without Cloudflare's Advanced Certificate Manager.

**Set up, in this order**

1. **Supabase** (only with `AUTH_MODE=supabase`), before anyone signs in on the new address: Authentication → URL Configuration. Site URL `https://app.example.com`. Redirect URLs: `https://app.example.com` (the sign-in link returns to the site's origin) and `https://app.example.com/**`. Keep the old entries until the move is finished.
2. **Railway** → service → Settings → Networking → **+ Custom Domain**. Railway shows a `CNAME` target (`xxxx.up.railway.app`) and a `TXT` ownership record. Both are required: without the `TXT` the domain answers 404.
3. **Cloudflare DNS:** add the `TXT` record exactly as shown, then `CNAME app → xxxx.up.railway.app`, **Proxied** (orange cloud). For the apex use `@`; Cloudflare flattens it. No `A`/`AAAA` record may remain for the name.
4. **Cloudflare SSL/TLS mode: Full**, as Railway's docs require. Not *Flexible*: Railway redirects HTTP to HTTPS, so it loops. Not *Full (strict)*: it fails with 526 while Railway serves its `*.up.railway.app` certificate during issuance or renewal. If the zone needs another mode elsewhere, use a Configuration Rule for this hostname.
5. **Always Use HTTPS** on. Zone-level **HSTS off**: the app already sends `Strict-Transport-Security: max-age=31536000` on its pages, for this host only.
6. Wait for Railway's green check. Don't delete and re-add the domain (Let's Encrypt allows 5 duplicate certificates a week). **Only during first setup, before anyone has opened the new address:** if the check stays on "Validating challenges", set the record to DNS only until it is green, then proxy it again. **After go-live**, switch to DNS only only while Railway shows the green check: browsers that have seen the app's HSTS header (remembered for a year) refuse the temporary `*.up.railway.app` certificate Railway serves until its own is issued.
7. **Railway variables:** `CORS_ORIGINS=https://app.example.com` (the web app is same-origin; this drops the old origins). Leave Railway's own CDN off. Never set `FORWARDED_ALLOW_IPS='*'`: uvicorn would then believe the first `X-Forwarded-For` entry, which any client can write (Cloudflare appends to that header, it does not replace it).

**Cloudflare features to keep off for this host**

- **Rocket Loader** (defers and rewrites the app's scripts) and **Email Address Obfuscation** (on by default; rewrites HTML). A Configuration Rule can turn either off for this hostname only.
- **Bot Fight Mode:** it covers the whole zone, rules cannot skip it, and it may challenge the app's `/api` calls.
- **Auto Minify** is deprecated; on an older zone, check that it is off.
- **Pseudo IPv4** (Network): keep it **Off** or **Add Header**, never **Overwrite Headers**. Overwrite replaces `CF-Connecting-IP` with a made-up IPv4 address per IPv6 address, so an IPv6 visitor gets a fresh lockout for every address in their /64.
- **Remove visitor IP headers** (Rules → Managed Transforms): keep it off. Without `CF-Connecting-IP` every visitor is counted as the Cloudflare address they came through, so many share one lockout and one set of limits.
- **No *Cache Everything* or Edge TTL rule** for this host. The defaults are right: `/_next/static/*` (hashed names, `immutable`) is cached; pages (`no-cache`) and API JSON are not.

**Known limits**

- **125 s:** Cloudflare returns error 524 when the origin sends no response within 125 s (only Enterprise can change this). AI turns are answered in one response. A normal turn takes seconds, but when Gemini or Sarvam are timing out, retries allow about 92 s per upstream call and a turn makes several, so a bad turn can pass 125 s. The server still finishes it; the user sees an error.
- **Login lockout** (`AUTH_MODE=password`): 10 wrong logins from one client IP (see *Client IP* above) lock that IP out for 15 minutes: everyone who shares that public IPv4 address (a whole office or home network behind one router) or that IPv6 /64. Forged `X-Forwarded-For` or `CF-Connecting-IP` headers do not change the IP it counts. One gap remains while the Railway-provided `*.up.railway.app` address is reachable: a Cloudflare Worker on someone else's account calls it from a Cloudflare address and may set `CF-Connecting-IP` to anything. Once the custom domain works, remove that address (service → Settings → Networking); run the lockout check below against it first. For defence in depth you can also add a Cloudflare WAF **rate limiting rule**: URI path equals `/api/v1/auth/login`, counted per IP (e.g. 5 requests per 10 s), action Block. It only covers requests that come through Cloudflare.
- **Vercel playground:** requests that reach the API through the Vercel playground's rewrite (`vercel.json`) all arrive from Vercel's addresses, so they share one lockout key and one per-IP ceiling: one person's 10 wrong logins there lock out everyone else using it for 15 minutes. Do not use the playground for real sign-ins; real users use the Railway/Cloudflare address. Removing the `*.up.railway.app` address also breaks the playground, since its rewrite targets that address.
- **Uploads:** Cloudflare Free and Pro accept requests up to 100 MB, above the app's 15 MB receipt limit.

**Check after the switch:** `curl -sI https://app.example.com/` gives 200 with `server: cloudflare` and `strict-transport-security`; `/health` gives 200; `/docs` gives 404; `http://` gives a 301 to `https://`; a `/_next/static/...js` URL fetched twice shows `cf-cache-status: HIT`.

**Check the login lockout** (`AUTH_MODE=password`). Each run locks the network you run it from out of sign-in for 15 minutes: everyone behind the same public IP (or IPv6 /64), not just your machine. So run it from a network nobody else needs, such as a phone hotspot on mobile data, and use a different one for each step.

1. The deploy log's `engageo starting` line says `client_ip=railway`.
2. Run the loop below against the `*.up.railway.app` address (`BASE=https://xxxx.up.railway.app`), **before** that address is removed. This is the only run that shows Railway's edge replaces a client-sent `X-Real-IP`: Cloudflare strips that header itself, so a run through the custom domain says nothing about it.
3. From another network, run it against the custom domain (`BASE=https://app.example.com`).
4. From a third network (or after the 15 minutes), a wrong login must give `401`, not `429`. A `429` here means every visitor is sharing one key (for example `client_ip=direct` on Railway, or one of the Cloudflare settings above): do not go live with password sign-in.

In steps 2 and 3, each try sends a wrong password with made-up client headers; tries 1–10 must give `401` and try 11 must give `429`. If try 11 still gives `401`, the lockout is being dodged: do not go live with password sign-in.

```sh
for i in $(seq 1 11); do
  curl -s -o /dev/null -w "$i %{http_code}\n" -X POST "$BASE/api/v1/auth/login" \
    -H 'Content-Type: application/json' -d '{"username":"lockout-check","password":"wrong"}' \
    -H "X-Forwarded-For: 10.0.$i.1" -H "CF-Connecting-IP: 10.1.$i.1" -H "X-Real-IP: 10.2.$i.1"
done
```

### Other notes

- **Database:** Supabase Postgres. Set `DATABASE_URL` to the pooled connection string. `postgres://` URLs are converted to the psycopg driver automatically. Migrations run at every start.
- **Supabase Auth** (`AUTH_MODE=supabase`): add the public address to the project's Redirect URLs and Site URL. JWTs are verified against the project's JWKS.
- **Secrets:** the Sarvam, Gemini and service-role keys stay in the backend environment only.
- **Demo data:** the demo business lives in its own organisation flagged `is_demo`. The seed script refuses to run in production.
- **Branding:** to swap in the official logo, put the file at `frontend/public/engageo-logo.svg` and set `NEXT_PUBLIC_LOGO_URL=/engageo-logo.svg`.
- **Build time:** every deploy rebuilds the web app (about 1–2 minutes) and needs npm and Google Fonts reachable.
- **Local image:** `docker build --build-arg AUTH_MODE=dev -t engageo .`, then run it with `-e ENVIRONMENT=development -e AUTH_MODE=dev` (the image defaults to production, which refuses the dev sign-in); the top of the `Dockerfile` has the full command.
