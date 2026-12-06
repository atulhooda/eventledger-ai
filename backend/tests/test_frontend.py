"""The API process also serving the exported web app (STATIC_DIR). No Postgres needed."""

import asyncio
import os
import subprocess
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

import app.main as main
from app.frontend import Frontend, serve_frontend
from app.main import app

BACKEND = Path(__file__).resolve().parent.parent
BIG_JS = "export const x = 1;\n" * 400  # over the 1 KB GZip minimum
SECRET = "SECRET-MUST-NOT-LEAK"
RID = "6b0e5d2e-0000-4000-8000-000000000001"
IMMUTABLE = "public, max-age=31536000, immutable"


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    """Replaces conftest's autouse table cleanup, which needs Postgres."""
    yield


@pytest.fixture
def out(tmp_path: Path) -> Path:
    """A miniature `next build` export (trailingSlash: false), plus files that must never leak."""
    root = tmp_path / "out"
    files = {
        "index.html": "<html>home</html>",
        "index.txt": "rsc:home",
        "404.html": "<html>page not found</html>",
        "events.html": "<html>events list</html>",
        "events.txt": "rsc:events",
        "events/__next._tree.txt": "rsc:tree",
        "events/view.html": "<html>event detail</html>",
        "events/view.txt": "rsc:event detail",
        "_next/static/chunks/app-3f2a1b.js": BIG_JS,
        "_next/static/css/a1b2c3.css": "body{margin:0}",
        "_next/static/media/inter-0a1b.woff2": "wOF2" * 400,
        "engageo-logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
        ".well-known/security.txt": "Contact: mailto:security@example.com",
        ".env": SECRET,
        ".git/config": SECRET,
    }
    for rel, body in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body)
    (tmp_path / "outside.txt").write_text(SECRET)
    os.symlink(tmp_path / "outside.txt", root / "leak.txt")  # a symlink out of the export
    return root


@pytest.fixture
def web(out: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(app.router, "default", app.router.default)  # restored after the test
    serve_frontend(app, str(out))  # exactly what main.py does when STATIC_DIR is set
    # /health runs `select 1`; SQLite answers it, so no Postgres is needed here.
    monkeypatch.setattr(main, "get_engine", lambda: create_engine("sqlite://"))
    return TestClient(app)


def raw(path: str, method: str = "GET", query: bytes = b"") -> tuple[int, dict[str, str], bytes]:
    """Calls the app with this exact decoded path, as uvicorn hands it over: no client tidies
    up '//' or '..' first."""
    scope: dict[str, Any] = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("utf-8", "surrogateescape"),
        "root_path": "",
        "query_string": query,
        "headers": [(b"host", b"testserver")],
        "client": ("127.0.0.1", 5000),
        "server": ("testserver", 80),
    }
    sent: list[dict[str, Any]] = []

    async def run() -> None:
        done = asyncio.Event()
        asked = False

        async def receive() -> dict[str, Any]:
            nonlocal asked
            if not asked:
                asked = True
                return {"type": "http.request", "body": b"", "more_body": False}
            await done.wait()  # the client stays connected until the response is sent
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            sent.append(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                done.set()

        await app(scope, receive, send)

    asyncio.run(run())
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], {k.decode(): v.decode() for k, v in start["headers"]}, body


# ------------------------------------------------------------------ pages and route payloads


@pytest.mark.parametrize(
    ("url", "text", "kind"),
    [
        ("/", "home", "text/html"),
        ("/events", "events list", "text/html"),
        ("/events.html", "events list", "text/html"),
        (f"/events/view?id={RID}", "event detail", "text/html"),
        ("/index.txt?_rsc=1", "rsc:home", "text/plain"),
        ("/events.txt?_rsc=abc", "rsc:events", "text/plain"),  # Next accepts text/plain here
        ("/events/view.txt", "rsc:event detail", "text/plain"),
        ("/events/__next._tree.txt", "rsc:tree", "text/plain"),
    ],
)
def test_pages_and_payloads_are_served_and_revalidated(
    web: TestClient, url: str, text: str, kind: str
) -> None:
    r = web.get(url, follow_redirects=False)
    assert r.status_code == 200
    assert text in r.text
    assert r.headers["content-type"].startswith(kind)
    assert r.headers["cache-control"] == "no-cache"
    assert "etag" in r.headers


def test_unknown_page_gets_the_404_page(web: TestClient) -> None:
    r = web.get("/no-such-page")
    assert r.status_code == 404
    assert "page not found" in r.text
    assert r.headers["cache-control"] == "no-cache"


def test_head_requests(web: TestClient) -> None:
    r = web.head("/events", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.content == b""
    assert r.headers["content-length"] == str(len("<html>events list</html>"))
    assert web.head("/no-such-page").status_code == 404


# ------------------------------------------------------------------ redirects


@pytest.mark.parametrize("kind", ["events", "clients", "vendors"])
def test_legacy_detail_links_redirect_temporarily(web: TestClient, kind: str) -> None:
    for url in (f"/{kind}/{RID}", f"/{kind}/{RID}/"):
        r = web.get(url, follow_redirects=False)
        assert r.status_code == 307  # temporary: browsers do not cache it, so it can be undone
        assert r.headers["location"] == f"/{kind}/view?id={RID}"  # relative: stays on https


def test_legacy_redirect_keeps_the_query(web: TestClient) -> None:
    rid = str(uuid.uuid4()).upper()
    r = web.get(f"/clients/{rid}?q=a&x=1", follow_redirects=False)
    assert r.headers["location"] == f"/clients/view?id={rid}&q=a&x=1"


@pytest.mark.parametrize(
    "url",
    [
        "/events/not-a-uuid",
        "/events/" + "-" * 36,
        f"/events/{RID}x",
        f"/events/{RID}/more",
        f"/payments/{RID}",
    ],
)
def test_non_uuid_detail_paths_get_the_404_page(web: TestClient, url: str) -> None:
    r = web.get(url, follow_redirects=False)
    assert r.status_code == 404
    assert "page not found" in r.text


@pytest.mark.parametrize(
    ("path", "query", "location"),
    [
        ("/events/", b"tab=x", "/events?tab=x"),
        ("/events/view/", f"id={RID}".encode(), f"/events/view?id={RID}"),
        ("/events//view", b"", "/events/view"),
        ("/events///", b"", "/events"),
        ("//", b"", "/"),
    ],
)
def test_one_url_per_page(path: str, query: bytes, location: str, web: TestClient) -> None:
    status, headers, _ = raw(path, query=query)
    assert status == 308  # as Next.js itself redirects (trailingSlash: false)
    assert headers["location"] == location


@pytest.mark.parametrize(
    "path",
    [
        "//evil.com/",
        "//evil.com",
        "///evil.com/",
        "//evil.com//",
        "//evil.com/events/",
        "/\\evil.com/",
        "/\\/evil.com/",
        f"//evil.com/events/{RID}",
    ],
)
def test_redirects_never_leave_the_site(web: TestClient, path: str) -> None:
    for query in (b"", b"next=//evil.com"):
        _, headers, _ = raw(path, query=query)
        location = headers.get("location", "/")
        assert location.startswith("/"), (path, location)
        # "//host" and "/\host" are other sites to a browser; "" would loop forever.
        assert location[1:2] not in ("/", "\\"), (path, location)


# ------------------------------------------------------------------ the API is untouched


@pytest.mark.parametrize("method", ["GET", "HEAD", "POST", "DELETE"])
@pytest.mark.parametrize("path", ["/api", "/api/", "/api/v1/nope", "/api/v2/events", "/api/x/y/z"])
def test_unknown_api_paths_keep_the_json_404(web: TestClient, method: str, path: str) -> None:
    r = web.request(method, path, follow_redirects=False)
    assert r.status_code == 404, (method, path)
    assert r.headers["content-type"] == "application/json", (method, path)
    if method != "HEAD":
        assert r.json() == {"detail": "Not Found"}


@pytest.mark.parametrize("path", ["//api/v1/nope", "//api/v1/events", f"/api/events/{RID}"])
def test_odd_api_shaped_paths_answer_as_before(web: TestClient, path: str) -> None:
    status, headers, body = raw(path)
    assert status == 404
    assert headers["content-type"] == "application/json"
    assert body == b'{"detail":"Not Found"}'


def test_api_routes_405s_and_slash_redirects_still_win(web: TestClient) -> None:
    r = web.get("/api/v1/me")  # a real route, reached (401 before any DB query)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "unauthorized"
    r = web.put("/api/v1/me")  # wrong method on a real route: still FastAPI's 405
    assert r.status_code == 405
    assert r.headers["allow"] == "GET"
    r = web.get("/api/v1/events/", follow_redirects=False)  # FastAPI's own slash redirect
    assert r.status_code == 307
    assert r.headers["location"].endswith("/api/v1/events")


def test_health_docs_and_openapi_are_not_shadowed(web: TestClient) -> None:
    assert web.get("/health").json()["status"] == "ok"
    assert web.post("/health").status_code == 405
    assert web.get("/openapi.json").json()["info"]["title"].endswith("API")
    assert "swagger" in web.get("/docs").text.lower()


def test_writes_to_page_urls_are_refused_as_before(web: TestClient) -> None:
    r = web.post("/events", json={})
    assert r.status_code == 404
    assert r.json() == {"detail": "Not Found"}


def test_websockets_are_not_served(web: TestClient) -> None:
    sent: list[dict[str, Any]] = []

    async def run() -> None:
        async def receive() -> dict[str, Any]:
            return {"type": "websocket.connect"}

        async def send(message: dict[str, Any]) -> None:
            sent.append(message)

        scope = {"type": "websocket", "path": "/events", "headers": [], "query_string": b""}
        await asyncio.wait_for(app(scope, receive, send), 5)

    asyncio.run(run())
    assert sent[0]["type"] == "websocket.close"


# ------------------------------------------------------------------ caching and headers


def test_hashed_assets_are_immutable_everything_else_revalidates(web: TestClient) -> None:
    js = web.get("/_next/static/chunks/app-3f2a1b.js")
    assert js.status_code == 200
    assert js.headers["cache-control"] == IMMUTABLE
    assert web.get("/engageo-logo.svg").headers["cache-control"] == "no-cache"
    missing = web.get("/_next/static/chunks/gone.js")
    assert missing.status_code == 404
    assert missing.headers["cache-control"] == "no-cache"  # a 404 is never cached for a year


def test_conditional_requests_get_304_with_the_same_cache_control(web: TestClient) -> None:
    for url, cache in (("/_next/static/chunks/app-3f2a1b.js", IMMUTABLE), ("/events", "no-cache")):
        etag = web.get(url, headers={"Accept-Encoding": "gzip"}).headers["etag"]
        again = web.get(url, headers={"If-None-Match": etag, "Accept-Encoding": "gzip"})
        assert again.status_code == 304
        assert again.content == b""
        assert again.headers["cache-control"] == cache


def test_a_missing_page_is_never_a_304(web: TestClient) -> None:
    r = web.get("/no-such-page", headers={"If-None-Match": "*"})
    assert r.status_code == 404


@pytest.mark.parametrize(
    ("url", "kind"),
    [
        ("/_next/static/chunks/app-3f2a1b.js", "javascript"),  # nosniff needs a real JS type
        ("/_next/static/css/a1b2c3.css", "text/css"),
        ("/_next/static/media/inter-0a1b.woff2", "font/woff2"),
        ("/engageo-logo.svg", "image/svg+xml"),
    ],
)
def test_content_types(web: TestClient, url: str, kind: str) -> None:
    assert kind in web.get(url).headers["content-type"]


def test_security_headers_on_the_web_app_only(web: TestClient) -> None:
    for url in ("/", "/no-such-page", "/_next/static/chunks/app-3f2a1b.js"):
        h = web.get(url).headers
        assert h["x-content-type-options"] == "nosniff"
        assert h["x-frame-options"] == "DENY"
        assert h["content-security-policy"] == "frame-ancestors 'none'"
        assert h["referrer-policy"] == "strict-origin-when-cross-origin"
        assert h["strict-transport-security"].startswith("max-age=")
    assert "x-frame-options" not in web.get("/openapi.json").headers  # the API is unchanged


def test_gzip_for_the_web_app_but_never_the_api(web: TestClient) -> None:
    gz = {"Accept-Encoding": "gzip"}
    r = web.get("/_next/static/chunks/app-3f2a1b.js", headers=gz)
    assert r.headers["content-encoding"] == "gzip"
    assert r.text == BIG_JS  # httpx decompresses
    plain = web.get("/_next/static/chunks/app-3f2a1b.js", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers
    font = web.get("/_next/static/media/inter-0a1b.woff2", headers=gz)
    assert "content-encoding" not in font.headers  # already compressed
    api = web.get("/openapi.json", headers=gz)
    assert "content-encoding" not in api.headers  # API responses are byte-for-byte unchanged


# ------------------------------------------------------------------ never outside the export


@pytest.mark.parametrize(
    "path",
    [
        "/.env",
        "/.git/config",
        "/../outside.txt",
        "/../../../../etc/passwd",
        "/_next/../../outside.txt",
        "/events/../../outside.txt",
        "/%2e%2e/outside.txt",  # still encoded (double-encoded on the wire)
        "/..%2foutside.txt",
        "/.well-known/../.env",
        "/leak.txt",  # a symlink pointing out of the export
        "/index.html\x00.js",
        "/" + "a" * 5000,
    ],
)
def test_traversal_dotfiles_and_symlinks_are_refused(web: TestClient, path: str) -> None:
    status, _, body = raw(path)
    assert status == 404, path
    assert SECRET.encode() not in body
    assert b"root:" not in body


def test_well_known_is_served(web: TestClient) -> None:
    r = web.get("/.well-known/security.txt")
    assert r.status_code == 200
    assert "security@" in r.text


def test_static_files_do_not_use_the_api_rate_limit(
    web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main.settings, "rate_limit_per_minute", 3)
    main._hits.clear()
    for _ in range(10):
        assert web.get("/_next/static/chunks/app-3f2a1b.js").status_code == 200
        assert web.get("/events").status_code == 200
    codes = [web.get("/api/v1/nope").status_code for _ in range(4)]
    assert codes == [404, 404, 404, 429]
    main._hits.clear()


# ------------------------------------------------------------------ the STATIC_DIR switch


def test_static_dir_unset_is_exactly_the_api(monkeypatch: pytest.MonkeyPatch) -> None:
    assert main.settings.static_dir == ""  # the suite runs with STATIC_DIR unset
    assert app.router.default == app.router.not_found
    monkeypatch.setattr(main, "get_engine", lambda: create_engine("sqlite://"))
    r = TestClient(app).get("/events")
    assert r.status_code == 404
    assert r.json() == {"detail": "Not Found"}


def _import_main(static_dir: str) -> subprocess.CompletedProcess[str]:
    code = (
        "from app.main import app; from app.frontend import Frontend; "
        "print(type(app.router.default).__name__)"
    )
    env = {**os.environ, "STATIC_DIR": static_dir}
    return subprocess.run(
        [sys.executable, "-c", code], cwd=BACKEND, env=env, capture_output=True, text=True
    )


def test_static_dir_set_installs_the_web_app(out: Path) -> None:
    p = _import_main(str(out))
    assert p.returncode == 0, p.stderr
    assert p.stdout.strip() == Frontend.__name__


def test_static_dir_without_a_build_fails_at_startup(tmp_path: Path) -> None:
    (tmp_path / "events.html").write_text("x")
    for static_dir in (str(tmp_path), str(tmp_path / "missing")):
        p = _import_main(static_dir)
        assert p.returncode != 0
        assert "has no index.html" in p.stderr
