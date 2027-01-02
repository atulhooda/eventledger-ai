"""The client IP behind Railway and Cloudflare, and the /api rate limits keyed on it (no DB)."""

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

import app.core.client_ip as cip
import app.main as main
from app.core.config import Settings, get_settings
from app.core.ratelimit import SlidingWindow
from app.main import app

CF_EDGE = "172.70.1.9"  # inside 172.64.0.0/13
CF_EDGE_V6 = "2a06:98c0:3600::103"  # inside 2a06:98c0::/29
RAILWAY_EDGE = "100.64.0.2"  # what uvicorn sees as the peer on Railway


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    """Replaces conftest's autouse table cleanup, which needs Postgres."""
    yield


@pytest.fixture
def use(monkeypatch: pytest.MonkeyPatch) -> Callable[..., Settings]:
    """Point client_ip (and the middleware) at settings with these overrides."""
    monkeypatch.delenv("RAILWAY_SERVICE_ID", raising=False)
    monkeypatch.delenv("RAILWAY_ENVIRONMENT_ID", raising=False)

    def _use(**overrides: Any) -> Settings:
        s = get_settings().model_copy(update=overrides)
        monkeypatch.setattr(cip, "get_settings", lambda: s)
        monkeypatch.setattr(main, "settings", s)
        return s

    return _use


def _req(peer: str | None, headers: dict[str, str] | None = None) -> Request:
    scope: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
        "client": (peer, 1234) if peer is not None else None,
    }
    return Request(scope)


# ------------------------------------------------------------------ client_ip


def test_direct_uses_the_tcp_peer_and_ignores_every_header(use: Callable[..., Settings]) -> None:
    use(client_ip_source="direct")
    forged = {
        "X-Forwarded-For": "1.1.1.1",
        "X-Real-IP": "2.2.2.2",
        "CF-Connecting-IP": "3.3.3.3",
    }
    assert cip.client_ip(_req("198.51.100.4", forged)) == "198.51.100.4"
    assert cip.client_ip(_req(CF_EDGE, forged)) == CF_EDGE


def test_railway_uses_x_real_ip(use: Callable[..., Settings]) -> None:
    use(client_ip_source="railway")
    r = _req(RAILWAY_EDGE, {"X-Real-IP": "203.0.113.9", "X-Forwarded-For": "9.9.9.9"})
    assert cip.client_ip(r) == "203.0.113.9"


def test_railway_behind_cloudflare_uses_cf_connecting_ip(use: Callable[..., Settings]) -> None:
    use(client_ip_source="railway")
    h = {"X-Real-IP": CF_EDGE, "CF-Connecting-IP": "203.0.113.50", "X-Forwarded-For": "6.6.6.6"}
    assert cip.client_ip(_req(RAILWAY_EDGE, h)) == "203.0.113.50"
    h6 = {"X-Real-IP": CF_EDGE_V6, "CF-Connecting-IP": "203.0.113.51"}
    assert cip.client_ip(_req(RAILWAY_EDGE, h6)) == "203.0.113.51"


def test_cf_connecting_ip_from_outside_cloudflare_is_ignored(
    use: Callable[..., Settings],
) -> None:
    use(client_ip_source="railway")
    # Someone calling the *.up.railway.app address directly writes the header themselves.
    h = {"X-Real-IP": "198.51.100.77", "CF-Connecting-IP": "203.0.113.50"}
    assert cip.client_ip(_req(RAILWAY_EDGE, h)) == "198.51.100.77"


def test_forwarded_for_is_never_used(use: Callable[..., Settings]) -> None:
    for mode in ("direct", "railway", "auto"):
        use(client_ip_source=mode)
        keys = {
            cip.client_ip(_req("198.51.100.4", {"X-Forwarded-For": f"10.0.0.{i}, 1.2.3.4"}))
            for i in range(20)
        }
        assert keys == {"198.51.100.4"}, mode


def test_invalid_header_values_fall_back_safely(use: Callable[..., Settings]) -> None:
    use(client_ip_source="railway")
    assert cip.client_ip(_req("198.51.100.4", {"X-Real-IP": "not-an-ip"})) == "198.51.100.4"
    assert cip.client_ip(_req("198.51.100.4", {"X-Real-IP": ""})) == "198.51.100.4"
    assert cip.client_ip(_req("198.51.100.4", {"X-Real-IP": "1.2.3.4, 5.6.7.8"})) == (
        "198.51.100.4"
    )
    # From Cloudflare, but with a broken visitor header: the Cloudflare address, not the junk.
    h = {"X-Real-IP": CF_EDGE, "CF-Connecting-IP": "<script>"}
    assert cip.client_ip(_req(RAILWAY_EDGE, h)) == CF_EDGE
    # Peer names that are not IPs (the test client) are kept, short; no peer at all is "unknown".
    assert cip.client_ip(_req("testclient")) == "testclient"
    assert cip.client_ip(_req("x" * 500)) == "x" * 64
    assert cip.client_ip(_req(None)) == "unknown"


def test_ipv6_visitors_are_grouped_by_their_64(use: Callable[..., Settings]) -> None:
    use(client_ip_source="railway")
    a = cip.client_ip(_req(RAILWAY_EDGE, {"X-Real-IP": "2001:db8:1:2::1"}))
    b = cip.client_ip(_req(RAILWAY_EDGE, {"X-Real-IP": "2001:db8:1:2:ffff:1:2:3"}))
    c = cip.client_ip(_req(RAILWAY_EDGE, {"X-Real-IP": "2001:db8:1:3::1"}))
    assert a == b == "2001:db8:1:2::/64"
    assert c != a
    h = {"X-Real-IP": CF_EDGE, "CF-Connecting-IP": "2001:DB8:1:2:abcd::9"}
    assert cip.client_ip(_req(RAILWAY_EDGE, h)) == a


def test_ipv4_mapped_ipv6_is_ipv4(use: Callable[..., Settings]) -> None:
    use(client_ip_source="direct")
    assert cip.client_ip(_req("::ffff:198.51.100.4")) == "198.51.100.4"
    use(client_ip_source="railway")
    h = {"X-Real-IP": "::ffff:" + CF_EDGE, "CF-Connecting-IP": "::ffff:203.0.113.5"}
    assert cip.client_ip(_req(RAILWAY_EDGE, h)) == "203.0.113.5"


def test_auto_detects_railway(
    use: Callable[..., Settings], monkeypatch: pytest.MonkeyPatch
) -> None:
    use(client_ip_source="auto")
    r = _req(RAILWAY_EDGE, {"X-Real-IP": "203.0.113.9"})
    assert cip.client_ip(r) == RAILWAY_EDGE
    monkeypatch.setenv("RAILWAY_SERVICE_ID", "svc-123")
    assert cip.client_ip(r) == "203.0.113.9"
    monkeypatch.delenv("RAILWAY_SERVICE_ID")
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_ID", "env-123")
    assert cip.client_ip(r) == "203.0.113.9"
    # An explicit "direct" wins over Railway's variables.
    use(client_ip_source="direct")
    monkeypatch.setenv("RAILWAY_SERVICE_ID", "svc-123")
    assert cip.client_ip(r) == RAILWAY_EDGE


def test_cloudflare_ranges_override(use: Callable[..., Settings]) -> None:
    use(client_ip_source="railway", cloudflare_ip_ranges="192.0.2.0/24, 2001:db8:ff::/48")
    via_custom = {"X-Real-IP": "192.0.2.10", "CF-Connecting-IP": "203.0.113.50"}
    assert cip.client_ip(_req(RAILWAY_EDGE, via_custom)) == "203.0.113.50"
    # The built-in list is replaced, not extended.
    via_real_cf = {"X-Real-IP": CF_EDGE, "CF-Connecting-IP": "203.0.113.50"}
    assert cip.client_ip(_req(RAILWAY_EDGE, via_real_cf)) == CF_EDGE


def test_bad_cloudflare_ranges_fail_at_startup() -> None:
    for bad in ("not-a-cidr", "173.245.48.0/20, 10.0.0.0/99", " , "):
        with pytest.raises(ValueError, match="CLOUDFLARE_IP_RANGES"):
            Settings(_env_file=None, cloudflare_ip_ranges=bad)
    ok = Settings(_env_file=None, cloudflare_ip_ranges=" 192.0.2.0/24 ,")
    assert ok.cloudflare_ip_ranges == "192.0.2.0/24"
    assert Settings(_env_file=None).client_ip_source == "auto"


def test_proxy_style_headers_are_not_believed(use: Callable[..., Settings]) -> None:
    # Requests relayed by another proxy are keyed on that proxy's address (Railway's X-Real-IP): a
    # caller sending X-Origin-Secret and its own X-Forwarded-For gets no fresh key.
    use(client_ip_source="railway")
    for i in range(5):
        h = {
            "X-Real-IP": "3.120.0.7",
            "X-Forwarded-For": f"203.0.113.{i}, 3.120.0.7",
            "X-Origin-Secret": "s" * 40,
        }
        assert cip.client_ip(_req(RAILWAY_EDGE, h)) == "3.120.0.7"


def test_built_in_ranges_cover_cloudflare_lists() -> None:
    nets = cip.cloudflare_networks("")
    assert len(nets) == 22
    assert any(n.version == 6 for n in nets)


# ------------------------------------------------------------------ the /api rate limiter


@pytest.fixture
def limited(use: Callable[..., Settings], monkeypatch: pytest.MonkeyPatch) -> TestClient:
    use(client_ip_source="railway", rate_limit_per_minute=3, rate_limit_per_ip_per_minute=5)
    monkeypatch.setattr(main, "_hits", SlidingWindow(60))
    return TestClient(app)


def _get(c: TestClient, ip: str, token: str | None = None, **extra: str) -> int:
    h = {"X-Real-IP": ip, **extra}
    if token:
        h["Authorization"] = f"Bearer {token}"
    return c.get("/api/v1/nope", headers=h).status_code


def test_anonymous_visitors_get_their_own_buckets(limited: TestClient) -> None:
    assert [_get(limited, "203.0.113.1") for _ in range(4)] == [404, 404, 404, 429]
    # Another visitor is not blocked by the first (before: all shared the proxy's address).
    assert _get(limited, "203.0.113.2") == 404
    # Rotating X-Forwarded-For does not buy a fresh bucket.
    assert _get(limited, "203.0.113.1", **{"X-Forwarded-For": "10.9.8.7"}) == 429
    r = limited.get("/api/v1/nope", headers={"X-Real-IP": "203.0.113.1"})
    assert r.json() == {
        "error": {"code": "rate_limited", "message": "Too many requests. Please slow down."}
    }


def test_junk_tokens_from_one_ip_hit_the_ip_ceiling(limited: TestClient) -> None:
    codes = [_get(limited, "203.0.113.1", token=f"junk-{i}") for i in range(7)]
    assert codes == [404] * 5 + [429] * 2
    # A different address still gets through.
    assert _get(limited, "203.0.113.2", token="junk-x") == 404


def test_one_token_keeps_its_own_limit(limited: TestClient) -> None:
    codes = [_get(limited, f"203.0.113.{i}", token="same") for i in range(1, 5)]
    assert codes == [404, 404, 404, 429]


def test_raw_tokens_are_never_kept(limited: TestClient) -> None:
    _get(limited, "203.0.113.1", token="secret-token-value")
    keys = list(main._hits._hits)
    assert keys and not any("secret-token-value" in k for k in keys)
    assert any(k.startswith("tok:") for k in keys)


def test_ip_ceiling_can_be_turned_off(
    use: Callable[..., Settings], monkeypatch: pytest.MonkeyPatch
) -> None:
    use(client_ip_source="railway", rate_limit_per_minute=3, rate_limit_per_ip_per_minute=0)
    monkeypatch.setattr(main, "_hits", SlidingWindow(60))
    c = TestClient(app)
    assert all(_get(c, "203.0.113.1", token=f"t{i}") == 404 for i in range(10))


def test_ip_ceiling_still_applies_when_the_per_token_limit_is_off(
    use: Callable[..., Settings], monkeypatch: pytest.MonkeyPatch
) -> None:
    use(client_ip_source="railway", rate_limit_per_minute=0, rate_limit_per_ip_per_minute=5)
    monkeypatch.setattr(main, "_hits", SlidingWindow(60))
    c = TestClient(app)
    codes = [_get(c, "203.0.113.1", token=f"made-up-{i}") for i in range(7)]
    assert codes == [404] * 5 + [429] * 2
    # Both limits at 0: nothing on /api is limited.
    use(client_ip_source="railway", rate_limit_per_minute=0, rate_limit_per_ip_per_minute=0)
    assert all(_get(c, "203.0.113.1", token=f"t{i}") == 404 for i in range(10))


def test_limiter_map_stays_bounded(
    use: Callable[..., Settings], monkeypatch: pytest.MonkeyPatch
) -> None:
    use(client_ip_source="railway", rate_limit_per_minute=3)
    clock = [1000.0]
    monkeypatch.setattr(main, "_hits", SlidingWindow(60, sweep_at=50, clock=lambda: clock[0]))
    c = TestClient(app)
    for i in range(230):
        _get(c, f"198.18.{i // 250}.{i % 250}")
    assert len(main._hits) == 230  # all live: kept
    clock[0] += 61  # every one of those has expired
    for i in range(60):
        _get(c, f"198.19.0.{i}")
    assert len(main._hits) == 60  # the 230 stale keys were swept


# ------------------------------------------------------------------ SlidingWindow


def test_sliding_window_drops_empty_keys_and_sweeps() -> None:
    w = SlidingWindow(10, sweep_at=100)
    w.add("a", now=0)
    assert w.count("a", now=5) == 1
    assert w.count("a", now=11) == 0
    assert len(w) == 0  # touched after expiry: deleted, not left as an empty deque
    for i in range(10_000):
        w.add(f"k{i}", now=0)
    assert len(w) <= 10_000
    for i in range(150):
        w.add(f"n{i}", now=100)
    assert len(w) == 150  # the 10,000 expired keys were swept


def test_sliding_window_sweeps_are_amortised() -> None:
    w = SlidingWindow(10, sweep_at=100)
    sweeps = 0
    real = w._sweep

    def counting(now: float) -> None:
        nonlocal sweeps
        sweeps += 1
        real(now)

    w._sweep = counting  # type: ignore[method-assign]
    for i in range(10_000):  # all live: nothing to drop, so sweeps must back off
        w.add(f"k{i}", now=0)
    assert len(w) == 10_000
    assert sweeps <= 10


def test_sliding_window_allow_is_all_or_nothing() -> None:
    w = SlidingWindow(60)
    assert w.allow([("a", 1), ("b", 5)], now=0)
    assert not w.allow([("b", 5), ("a", 1)], now=1)  # "a" is full: "b" is not charged
    assert w.count("b", now=1) == 1
    assert w.allow([("a", 0), ("b", 5)], now=2)  # limit 0 = not limited, not counted
    assert w.count("a", now=2) == 1
