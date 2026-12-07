import os
import uuid
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

from alembic import command

os.environ["AUTH_MODE"] = "dev"
os.environ["ENVIRONMENT"] = "test"
os.environ["RATE_LIMIT_PER_MINUTE"] = "0"
os.environ["RATE_LIMIT_PER_IP_PER_MINUTE"] = "0"
# AI tests never touch real providers: keys are blanked and providers are mocked per test.
os.environ["GEMINI_API_KEY"] = ""
os.environ["SARVAM_API_KEY"] = ""
os.environ["AI_RATE_LIMIT_PER_MINUTE"] = "0"
os.environ["STORAGE_DIR"] = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "var", "test-uploads"
)

from app.core.config import get_settings
from app.core.db import set_engine
from app.main import app
from app.models import User

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture(scope="session")
def engine() -> Iterator[Engine]:
    url = get_settings().test_database_url
    eng = create_engine(url, future=True)
    with eng.begin() as c:
        c.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"))
    cfg = Config(os.path.join(BACKEND, "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(BACKEND, "alembic"))
    cfg.attributes["url"] = url
    command.upgrade(cfg, "head")
    set_engine(eng)
    yield eng
    eng.dispose()


@pytest.fixture(autouse=True)
def clean(engine: Engine) -> Iterator[None]:
    yield
    with engine.begin() as c:
        tables = (
            c.execute(
                text(
                    "select tablename from pg_tables where schemaname='public' "
                    "and tablename <> 'alembic_version'"
                )
            )
            .scalars()
            .all()
        )
        c.execute(text(f"TRUNCATE {', '.join(tables)} CASCADE"))


class Api:
    """Thin authenticated client bound to one user + org."""

    def __init__(self, client: TestClient, user_id: uuid.UUID) -> None:
        self.c = client
        self.user_id = user_id
        self.org_id: str | None = None

    def h(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        h = {"Authorization": f"Bearer dev:{self.user_id}"}
        if self.org_id:
            h["X-Org-Id"] = self.org_id
        return {**h, **(extra or {})}

    def req(
        self,
        method: str,
        path: str,
        expect: int | None = None,
        headers: dict[str, str] | None = None,
        **kw: Any,
    ) -> Any:
        r = self.c.request(method, f"/api/v1{path}", headers=self.h(headers), **kw)
        if expect is not None:
            assert r.status_code == expect, f"{method} {path} -> {r.status_code}: {r.text}"
        return r.json() if r.content else None

    def get(self, path: str, expect: int = 200, **kw: Any) -> Any:
        return self.req("GET", path, expect, **kw)

    def post(self, path: str, json: Any = None, expect: int = 201, **kw: Any) -> Any:
        return self.req("POST", path, expect, json=json, **kw)

    def patch(self, path: str, json: Any, expect: int = 200) -> Any:
        return self.req("PATCH", path, expect, json=json)

    def put(self, path: str, json: Any, expect: int = 200) -> Any:
        return self.req("PUT", path, expect, json=json)

    # --- conveniences
    def category(self, name: str, kind: str = "expense") -> str:
        cats = self.get(f"/categories?kind={kind}")
        return next(c["id"] for c in cats if c["name"] == name)

    def account(self, system_key: str) -> str:
        accts = self.get("/accounts")
        return next(a["id"] for a in accts if a["system_key"] == system_key)

    def balance(self, system_key: str) -> int:
        accts = self.get("/accounts")
        return next(a["balance_paise"] for a in accts if a["system_key"] == system_key)

    def txn(self, expect: int = 201, **body: Any) -> Any:
        return self.post("/transactions", body, expect=expect)


@pytest.fixture
def client(engine: Engine) -> TestClient:
    return TestClient(app)


@pytest.fixture
def make_api(engine: Engine, client: TestClient) -> Callable[..., Api]:
    def _make(
        email: str | None = None,
        org_name: str | None = "Test Events",
        role_in: Api | None = None,
        role: str = "owner",
    ) -> Api:
        uid = uuid.uuid4()
        with engine.begin() as c:
            c.execute(
                User.__table__.insert().values(
                    id=uid, email=email or f"{uid}@example.com", full_name="Test User"
                )
            )
        api = Api(client, uid)
        if role_in is not None:
            role_in.post("/org/members", {"email": email or f"{uid}@example.com", "role": role})
            api.org_id = role_in.org_id
        elif org_name:
            org = api.post("/orgs", {"name": org_name})
            api.org_id = org["id"]
        return api

    return _make


@pytest.fixture
def api(make_api: Callable[..., Api]) -> Api:
    return make_api()


LAKH = 100_000 * 100  # paise
K = 1_000 * 100  # ₹1,000 in paise
