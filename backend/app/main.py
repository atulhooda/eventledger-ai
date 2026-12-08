import hashlib
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.api import ai, auth, documents, events, masters, org, reports, transactions
from app.core.client_ip import client_ip, resolve_source
from app.core.config import get_settings
from app.core.db import get_engine
from app.core.errors import AppError
from app.core.ratelimit import SlidingWindow
from app.frontend import serve_frontend

log = logging.getLogger("engageo")
settings = get_settings()

# No interactive API docs in production: Swagger UI and ReDoc load third-party JavaScript from
# a CDN (no integrity check), and with STATIC_DIR they would share the web app's origin, where
# the sign-in token is stored. Development and test keep /docs, /redoc and /openapi.json.
_api_docs = settings.environment != "production"


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # One line per start, so the deploy logs show the mode the service is really in. uvicorn's
    # own logger, because uvicorn's default logging gives other loggers (like "engageo") no
    # handler, and their INFO lines would vanish. Names and flags only: never a secret or a URL.
    logging.getLogger("uvicorn.error").info(
        "engageo starting: environment=%s auth_mode=%s api_docs=%s web_app=%s client_ip=%s",
        settings.environment,
        settings.auth_mode,
        "on" if _api_docs else "off",
        "on" if settings.static_dir else "off",
        resolve_source(settings.client_ip_source),
    )
    yield


app = FastAPI(
    title=f"{settings.app_name} API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url="/docs" if _api_docs else None,
    redoc_url="/redoc" if _api_docs else None,
    openapi_url="/openapi.json" if _api_docs else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["Authorization", "Content-Type", "X-Org-Id", "Idempotency-Key"],
)

# Per-minute sliding-window limits on /api, keyed on the client IP (app.core.client_ip):
# - no Authorization header: one bucket per client IP ("anon:<ip>"), RATE_LIMIT_PER_MINUTE;
# - with one: a bucket per token ("tok:<sha256>", the raw token is never kept), same limit,
#   plus a shared ceiling per client IP ("ip:<ip>", RATE_LIMIT_PER_IP_PER_MINUTE), so made-up
#   tokens from one address cannot each get a fresh bucket.
# In-process: fine for a single Railway instance; swap for Redis if the API is scaled out.
_hits = SlidingWindow(60)


def _rate_limit_checks(request: Request) -> list[tuple[str, int]]:
    ip = client_ip(request)
    auth_header = request.headers.get("authorization")
    if not auth_header:
        return [(f"anon:{ip}", settings.rate_limit_per_minute)]
    digest = hashlib.sha256(auth_header.encode()).hexdigest()
    return [
        (f"tok:{digest}", settings.rate_limit_per_minute),
        (f"ip:{ip}", settings.rate_limit_per_ip_per_minute),
    ]


@app.middleware("http")
async def rate_limit(request: Request, call_next: Any) -> Any:
    if (
        (settings.rate_limit_per_minute > 0 or settings.rate_limit_per_ip_per_minute > 0)
        and request.url.path.startswith("/api/")
        and not _hits.allow(_rate_limit_checks(request))
    ):
        return JSONResponse(
            status_code=429,
            content={
                "error": {
                    "code": "rate_limited",
                    "message": "Too many requests. Please slow down.",
                }
            },
        )
    return await call_next(request)


@app.exception_handler(AppError)
async def app_error(_: Request, exc: AppError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {"code": exc.code, "message": exc.message, "details": exc.details}},
    )


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    errs = exc.errors()
    first = errs[0] if errs else {}
    field = ".".join(str(p) for p in first.get("loc", [])[1:])
    msg = f"{field}: {first.get('msg')}" if field else str(first.get("msg", "Invalid input"))
    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "validation_failed",
                "message": msg,
                "details": [{"loc": e.get("loc"), "msg": e.get("msg")} for e in errs],
            }
        },
    )


@app.exception_handler(IntegrityError)
async def integrity_error(_: Request, exc: IntegrityError) -> JSONResponse:
    log.warning("integrity error: %s", exc.orig)
    return JSONResponse(
        status_code=409,
        content={
            "error": {
                "code": "conflict",
                "message": "This conflicts with existing data or a ledger rule.",
            }
        },
    )


@app.get("/health")
def health() -> dict[str, str]:
    with get_engine().connect() as c:
        c.execute(text("select 1"))
    return {"status": "ok", "auth_mode": settings.auth_mode}


for r in (
    auth.router,
    org.router,
    masters.router,
    events.router,
    transactions.router,
    documents.router,
    reports.router,
    ai.router,
):
    app.include_router(r, prefix="/api/v1")

# Last, after every router: the web app only answers what no API route claimed.
if settings.static_dir:
    serve_frontend(app, settings.static_dir)
