"""The client address that the rate limits and the login lockout count against.

This is a throttling key, never an identity: nothing is authorized by it.

Where it comes from (CLIENT_IP_SOURCE):

* ``direct``: the TCP peer. Local runs, or a server exposed without a proxy.
* ``railway``: Railway's edge puts the address it saw in ``X-Real-IP``. When that address is one
  of Cloudflare's, the request came through a proxied Cloudflare hostname, and the visitor is the
  ``CF-Connecting-IP`` that Cloudflare wrote. ``CF-Connecting-IP`` from any other address is
  ignored: anyone can reach the service's ``*.up.railway.app`` address and write that header.
* ``auto`` (default): ``railway`` when Railway's own variables are present, else ``direct``.

``X-Forwarded-For`` is never read: its first entry is whatever the client sent (Cloudflare and
Railway append to it, they do not replace it).

IPv6 visitors are keyed by their /64, since one subscriber can rotate through a whole /64.
"""

import ipaddress
import os
from functools import lru_cache
from typing import Literal

from fastapi import Request

from app.core.config import get_settings

IpAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
IpNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network

# Cloudflare's published ranges, from https://www.cloudflare.com/ips-v4 and
# https://www.cloudflare.com/ips-v6, fetched 2026-12-07. CLOUDFLARE_IP_RANGES replaces this list.
CLOUDFLARE_RANGES: tuple[str, ...] = (
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
)

# Railway sets these in every service at runtime.
_RAILWAY_ENV = ("RAILWAY_SERVICE_ID", "RAILWAY_ENVIRONMENT_ID")
_MAX_RAW = 64  # a peer name that is not an IP (e.g. "testclient") is kept, but short


@lru_cache(maxsize=4)
def cloudflare_networks(spec: str = "") -> tuple[IpNetwork, ...]:
    """The ranges to trust for CF-Connecting-IP; ``spec`` is CLOUDFLARE_IP_RANGES ("" = built in).

    Settings validation has already rejected a bad CIDR, so this does not fail at request time.
    """
    entries = [p.strip() for p in spec.split(",") if p.strip()] or list(CLOUDFLARE_RANGES)
    return tuple(ipaddress.ip_network(p, strict=False) for p in entries)


def resolve_source(setting: str) -> Literal["direct", "railway"]:
    if setting == "railway":
        return "railway"
    if setting == "direct":
        return "direct"
    return "railway" if any(os.environ.get(n, "").strip() for n in _RAILWAY_ENV) else "direct"


def _parse(value: str | None) -> IpAddress | None:
    if not value:
        return None
    try:
        addr = ipaddress.ip_address(value.strip())
    except ValueError:
        return None
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    return addr


def _key(addr: IpAddress) -> str:
    if isinstance(addr, ipaddress.IPv6Address):
        return str(ipaddress.IPv6Network((addr, 64), strict=False))
    return str(addr)


def client_ip(request: Request) -> str:
    s = get_settings()
    raw_peer = request.client.host if request.client else ""
    peer = _parse(raw_peer)
    if resolve_source(s.client_ip_source) == "railway":
        peer = _parse(request.headers.get("x-real-ip")) or peer
        if peer is not None and any(peer in n for n in cloudflare_networks(s.cloudflare_ip_ranges)):
            visitor = _parse(request.headers.get("cf-connecting-ip"))
            if visitor is not None:
                return _key(visitor)
    if peer is not None:
        return _key(peer)
    return raw_peer[:_MAX_RAW] or "unknown"
