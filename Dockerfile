# check=skip=SecretsUsedInArgOrEnv
# (The build arguments below are public by design: AUTH_MODE and the Supabase anon key end up
# in the browser JavaScript anyway. Real secrets are runtime variables, never build arguments.)
#
# Engageo: one image that serves the API (FastAPI) and the web app (Next.js static export)
# from the same origin. Railway: service Root Directory "/" (the repo root); Railway uses this
# file automatically because it is named "Dockerfile" and sits at the root.
#
# The image runs with ENVIRONMENT=production unless told otherwise, so a service that forgets
# to set it still fails closed: no API docs, and AUTH_MODE=dev (the sign-in mock, and the
# default when AUTH_MODE is unset) is refused at start. Production also refuses
# STORAGE_BACKEND=local, the default when STORAGE_BACKEND is unset, so the service MUST set
# STORAGE_BACKEND=supabase with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or the first deploy
# stops at start and never passes /health. Each start logs one "engageo starting: ..." line
# with the mode in force. A local run with the dev sign-in must say ENVIRONMENT=development
# (and STORAGE_BACKEND=local, the default) explicitly:
#
# Local build:  docker build --build-arg AUTH_MODE=dev -t engageo .
# Local run:    docker run --rm -p 8000:8000 -e ENVIRONMENT=development -e AUTH_MODE=dev \
#                 -e DATABASE_URL=postgresql+psycopg://USER:PASS@host.docker.internal:5433/eventledger_dev engageo
# (Inside a container "localhost" is the container itself, so backend/.env's DATABASE_URL does
# not reach a database on your machine; host.docker.internal does.)

############################ 1. Web app: Next.js static export ############################
FROM node:22.23.5-trixie-slim AS web
WORKDIR /src/frontend
ENV NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# pnpm comes from package.json "packageManager" (pnpm@9.12.0) through corepack.
RUN corepack enable
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./

# NEXT_PUBLIC_* values are written into the browser JavaScript at build time, so they are
# build arguments here, not runtime variables. Railway passes every service variable to the
# build, but a Dockerfile only sees the ones it declares with ARG.
# scripts/build-export.mjs does the rest, in one step whose RUN line names no build argument
# (BuildKit prints RUN lines with their $VARIABLES filled in, so a key named there would reach
# the build log before any check could refuse it). It:
# - fails the build if the Supabase "anon" key is anything but a publishable key or an anon
#   JWT (every NEXT_PUBLIC_* value is readable by anyone who opens the site), if
#   NEXT_PUBLIC_AUTH_MODE is set without AUTH_MODE, or if one of exactly these pairs is both set
#   and differs: NEXT_PUBLIC_AUTH_MODE / AUTH_MODE, NEXT_PUBLIC_SUPABASE_URL / SUPABASE_URL,
#   NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY (no key is printed). NEXT_PUBLIC_APP_NAME
#   and NEXT_PUBLIC_LOGO_URL are free overrides, never compared. Best: set only
#   AUTH_MODE / SUPABASE_URL / SUPABASE_ANON_KEY;
# - fills each NEXT_PUBLIC_* value from that backend twin, then runs `pnpm build` and checks
#   that out/index.html exists.
# The pages keep the values they were built with. After changing AUTH_MODE or SUPABASE_*, build
# again: a restart, or a different `docker run -e`, does not change the pages.
# NEXT_PUBLIC_API_URL is deliberately NOT declared: this image always calls its own origin.
ARG APP_NAME
ARG AUTH_MODE
ARG SUPABASE_URL
ARG SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_APP_NAME
ARG NEXT_PUBLIC_AUTH_MODE
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_LOGO_URL
RUN node scripts/build-export.mjs

############################ 2. API dependencies: uv -> /app/.venv ############################
FROM python:3.12.16-slim-trixie AS api-deps
COPY --from=ghcr.io/astral-sh/uv:0.13.10 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_NO_CACHE=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /app
COPY backend/pyproject.toml backend/uv.lock ./
# --locked fails the build if uv.lock is out of date with pyproject.toml. No dev tools.
RUN uv sync --locked --no-dev --no-install-project

############################ 3. Runtime ############################
FROM python:3.12.16-slim-trixie
# ENVIRONMENT=production makes the image fail closed (see the top of this file). Override it
# only for a local run.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:${PATH}" \
    STATIC_DIR=/app/static \
    ENVIRONMENT=production
RUN groupadd --gid 10001 app \
 && useradd --uid 10001 --gid app --home-dir /app --no-create-home --shell /usr/sbin/nologin app
WORKDIR /app
COPY --from=api-deps /app/.venv /app/.venv
COPY backend/alembic.ini ./
COPY backend/alembic ./alembic
COPY backend/app ./app
COPY backend/scripts ./scripts
COPY --from=web /src/frontend/out ./static
# Code stays root-owned (read-only for the app). var/ is only for STORAGE_BACKEND=local, which
# the backend refuses in production; it exists so a local `docker run` can store receipts.
RUN python -m compileall -q app alembic scripts \
 && mkdir -p var && chown app:app var
USER app
EXPOSE 8000
# Same start as backend/railway.json and backend/Procfile: migrations first, then the server.
# Shell form so $PORT (set by Railway) expands; exec so uvicorn gets SIGTERM on redeploys.
CMD ["/bin/sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]
