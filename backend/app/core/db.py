import os
from collections.abc import Iterator
from typing import Any

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.core.config import get_settings

_engine: Engine | None = None
_SessionLocal: sessionmaker[Session] | None = None


def get_engine() -> Engine:
    global _engine, _SessionLocal
    if _engine is None:
        url = get_settings().database_url
        kwargs: dict[str, Any] = {"pool_pre_ping": True, "future": True}
        # Serverless (Vercel): instances are short-lived, so don't hold a connection pool.
        if os.environ.get("VERCEL"):
            kwargs["poolclass"] = NullPool
        # Supabase/PgBouncer transaction pooler (port 6543) cannot keep prepared statements.
        if ":6543/" in url:
            kwargs["connect_args"] = {"prepare_threshold": None}
        _engine = create_engine(url, **kwargs)
        _SessionLocal = sessionmaker(bind=_engine, autoflush=False, expire_on_commit=False)
    return _engine


def set_engine(engine: Engine) -> None:
    """Used by tests to point the app at the test database."""
    global _engine, _SessionLocal
    _engine = engine
    _SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def session_factory() -> sessionmaker[Session]:
    get_engine()
    assert _SessionLocal is not None
    return _SessionLocal


def get_db() -> Iterator[Session]:
    """One DB transaction per request: commit on success, roll back on any error.

    Inject it with ``Depends(get_db, scope="function")``: that runs the commit before the
    response is sent, so a client never gets a success for a write that later failed to
    commit, and a follow-up request always sees the write.
    """
    db = session_factory()()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
