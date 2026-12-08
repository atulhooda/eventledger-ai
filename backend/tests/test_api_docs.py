"""The interactive API docs (/docs, /redoc, /openapi.json) are off in production.

Swagger UI and ReDoc load third-party JavaScript from a CDN without an integrity check. With
STATIC_DIR the web app shares the API's origin, where the sign-in token is stored, so those
pages must not exist in production. Each case imports the app in a fresh process, because
settings are read once at import. No database is needed. The last tests check the one line the
app logs at start, which says which of these modes is in force.
"""

import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent
DOCS = ("/docs", "/redoc", "/openapi.json")

# The least a production process needs to start (throwaway values, never real ones).
PRODUCTION = {
    "ENVIRONMENT": "production",
    "AUTH_MODE": "password",
    "LOGIN_USERNAME": "owner",
    "LOGIN_PASSWORD": "throwaway-pass",
    "LOGIN_USER_ID": "00000000-0000-4000-8000-000000000001",
    "AUTH_SECRET": "x" * 40,
    "STORAGE_BACKEND": "supabase",
    "SUPABASE_URL": "https://example.supabase.co",
    "SUPABASE_SERVICE_ROLE_KEY": "dummy",
}


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    """Replaces conftest's autouse table cleanup, which needs Postgres."""
    yield


# Prints the status and body start of each docs URL.
DOCS_CODE = (
    "import json; from fastapi.testclient import TestClient; from app.main import app; "
    "c = TestClient(app); "
    f"print(json.dumps({{p: [c.get(p).status_code, c.get(p).text[:2000]] for p in {DOCS!r}}}))"
)


def _run(env: dict[str, str], code: str = DOCS_CODE) -> subprocess.CompletedProcess[str]:
    """Runs `code` (by default DOCS_CODE) in a fresh process with this env, on top of the test
    env minus every PRODUCTION name, and never backend/.env."""
    base = {k: v for k, v in os.environ.items() if k not in PRODUCTION}
    # An empty working directory, so a developer's backend/.env (read from the working directory)
    # cannot add to or change the env under test; PYTHONPATH finds the app instead.
    with tempfile.TemporaryDirectory() as empty:
        return subprocess.run(
            [sys.executable, "-c", code],
            cwd=empty,
            env={**base, "PYTHONPATH": str(BACKEND), "STATIC_DIR": "", **env},
            capture_output=True,
            text=True,
        )


def _get(env: dict[str, str]) -> dict[str, tuple[int, str]]:
    """Status and body start of each docs URL, from an app imported with exactly this env."""
    p = _run(env)
    assert p.returncode == 0, p.stderr
    return {k: (v[0], v[1]) for k, v in json.loads(p.stdout.strip().splitlines()[-1]).items()}


def _image_env() -> dict[str, str]:
    """The ENV the root Dockerfile's final (runtime) stage sets, minus PATH and STATIC_DIR
    (paths inside the image)."""
    dockerfile = (BACKEND.parent / "Dockerfile").read_text()
    runtime = re.split(r"(?m)^FROM\s", dockerfile)[-1]
    joined = re.sub(r"\\\n", " ", runtime)
    env: dict[str, str] = {}
    for line in joined.splitlines():
        if line.startswith("ENV "):
            for item in shlex.split(line[4:]):
                name, _, value = item.partition("=")
                env[name] = value
    return {k: v for k, v in env.items() if k not in ("PATH", "STATIC_DIR")}


def test_docs_are_off_in_production() -> None:
    got = _get(PRODUCTION)
    for path in DOCS:
        assert got[path][0] == 404, (path, got[path])


@pytest.mark.parametrize("environment", ["development", "test"])
def test_docs_stay_on_outside_production(environment: str) -> None:
    got = _get({"ENVIRONMENT": environment, "AUTH_MODE": "dev", "STORAGE_BACKEND": "local"})
    assert all(got[p][0] == 200 for p in DOCS), got
    assert "swagger" in got["/docs"][1].lower()
    assert "redoc" in got["/redoc"][1].lower()
    assert got["/openapi.json"][1].startswith("{")


def test_docs_stay_off_in_production_with_the_web_app(tmp_path: Path) -> None:
    """With STATIC_DIR the paths fall through to the web app, which has no such pages."""
    (tmp_path / "index.html").write_text("<html>home</html>")
    (tmp_path / "404.html").write_text("<html>page not found</html>")
    got = _get({**PRODUCTION, "STATIC_DIR": str(tmp_path)})
    for path in DOCS:
        status, body = got[path]
        assert status == 404, (path, got[path])
        assert "swagger" not in body.lower() and "redoc" not in body.lower()
        assert '"openapi"' not in body


def test_the_image_fails_closed_without_environment() -> None:
    """A service that sets no ENVIRONMENT and no AUTH_MODE must not start with the dev sign-in
    mock, and one that sets only its sign-in must not serve the docs."""
    image = _image_env()
    assert image.get("ENVIRONMENT") == "production", image

    # Nothing set by the service: AUTH_MODE defaults to dev, which production refuses.
    p = _run(
        {**image, "STORAGE_BACKEND": "supabase", "SUPABASE_URL": "https://example.supabase.co"}
    )
    assert p.returncode != 0
    assert "AUTH_MODE=dev is a development mock" in p.stderr

    # Only the sign-in set (no ENVIRONMENT): the docs stay off.
    signed_in = {k: v for k, v in PRODUCTION.items() if k != "ENVIRONMENT"}
    got = _get({**signed_in, **image})
    for path in DOCS:
        assert got[path][0] == 404, (path, got[path])


def test_a_local_run_of_the_image_can_still_ask_for_development() -> None:
    got = _get(
        {
            **_image_env(),
            "ENVIRONMENT": "development",
            "AUTH_MODE": "dev",
            "STORAGE_BACKEND": "local",
        }
    )
    assert all(got[p][0] == 200 for p in DOCS), got


# Starts and stops the app under uvicorn's default logging (what `uvicorn app.main:app` sets up).
STARTUP_CODE = (
    "import logging.config, uvicorn.config; "
    "logging.config.dictConfig(uvicorn.config.LOGGING_CONFIG); "
    "from fastapi.testclient import TestClient; from app.main import app\n"
    "with TestClient(app): pass"
)


def test_the_start_line_shows_the_mode_without_secrets() -> None:
    p = _run(PRODUCTION, STARTUP_CODE)
    assert p.returncode == 0, p.stderr
    line = (
        "engageo starting: environment=production auth_mode=password api_docs=off web_app=off"
        " client_ip=direct"
    )
    assert line in p.stderr, p.stderr
    for name in ("LOGIN_PASSWORD", "AUTH_SECRET", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"):
        assert PRODUCTION[name] not in p.stderr + p.stdout, name


def test_the_start_line_shows_the_client_ip_source_on_railway() -> None:
    env = {**PRODUCTION, "RAILWAY_SERVICE_ID": "svc-1"}
    p = _run(env, STARTUP_CODE)
    assert p.returncode == 0, p.stderr
    assert "web_app=off client_ip=railway\n" in p.stderr, p.stderr


def test_the_start_line_shows_development_and_the_web_app(tmp_path: Path) -> None:
    (tmp_path / "index.html").write_text("<html>home</html>")
    env = {
        "ENVIRONMENT": "development",
        "AUTH_MODE": "dev",
        "STORAGE_BACKEND": "local",
        "STATIC_DIR": str(tmp_path),
    }
    p = _run(env, STARTUP_CODE)
    assert p.returncode == 0, p.stderr
    line = "engageo starting: environment=development auth_mode=dev api_docs=on web_app=on"
    assert line in p.stderr, p.stderr
