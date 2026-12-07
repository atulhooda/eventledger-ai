import logging
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.api import ai, auth, events, masters, org, reports, transactions
from app.core.config import get_settings
from app.core.db import get_engine
from app.core.errors import AppError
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
        "engageo starting: environment=%s auth_mode=%s api_docs=%s web_app=%s",
        settings.environment,
        settings.auth_mode,
        "on" if _api_docs else "off",
        "on" if settings.static_dir else "off",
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

# Simple per-client sliding-window rate limit. In-process: fine for a single Railway
# instance; swap for Redis if the API is scaled horizontally.
_hits: dict[str, deque[float]] = defaultdict(deque)


@app.middleware("http")
async def rate_limit(request: Request, call_next: Any) -> Any:
    limit = settings.rate_limit_per_minute
    if limit > 0 and request.url.path.startswith("/api/"):
        key = request.headers.get("authorization") or (
            request.client.host if request.client else "anon"
        )
        now = time.monotonic()
        q = _hits[key]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= limit:
            return JSONResponse(
                status_code=429,
                content={
                    "error": {
                        "code": "rate_limited",
                        "message": "Too many requests. Please slow down.",
                    }
                },
            )
        q.append(now)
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
    reports.router,
    ai.router,
):
    app.include_router(r, prefix="/api/v1")

# Last, after every router: the web app only answers what no API route claimed.
if settings.static_dir:
    serve_frontend(app, settings.static_dir)
