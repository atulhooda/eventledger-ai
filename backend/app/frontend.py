"""Serve the exported frontend (frontend/out, Next.js `output: "export"`) from the API process.

`serve_frontend` makes it the router's fallback (`app.router.default`). FastAPI calls the
fallback only after every API route, every 405 and every API trailing-slash redirect has been
tried, so /api/v1/*, /health, /docs and /openapi.json answer exactly as before, and any /api path
that no route claims keeps the JSON 404. With STATIC_DIR unset, none of this is installed.
"""

import os
import re
import stat
from urllib.parse import quote

import anyio.to_thread
from fastapi import FastAPI
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import FileResponse, RedirectResponse, Response
from starlette.staticfiles import NotModifiedResponse, StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send

# Files under /_next/static/ have a content hash in their name, so they can be cached for good.
# Everything else (the HTML pages, the .txt route payloads, public/ files) keeps its name across
# deploys, so the browser checks it again each time (a cheap 304 when unchanged) and a deploy
# never leaves a browser holding HTML that points at deleted chunks.
CACHE_FOREVER = "public, max-age=31536000, immutable"
CACHE_REVALIDATE = "no-cache"

# Web app responses only; API responses stay byte-for-byte as they were. No script-src: Next's
# inline bootstrap scripts and the voice recorder's blob: worklet (lib/voice/recorder.ts) need it.
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000",  # browsers ignore it over plain http
}

# Detail pages moved from /events/<id> to /events/view?id=<id> (a static export has one file per
# page). Old links, such as bookmarks and links in stored assistant replies, are redirected.
LEGACY_DETAIL = frozenset({"events", "clients", "vendors"})
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)


def _segments(path: str) -> list[str]:
    return [s for s in path.split("/") if s]


class Frontend:
    def __init__(self, directory: str, not_found: ASGIApp) -> None:
        self.directory = os.path.realpath(directory)
        if not os.path.isfile(os.path.join(self.directory, "index.html")):
            # Fail at startup, so a deploy without a frontend build never replaces a working one.
            raise RuntimeError(f"STATIC_DIR={directory!r} has no index.html. Build the frontend.")
        # Starlette's lookup: realpath + commonpath, so no "..", encoded dots or symlink leaves
        # the directory.
        self.files = StaticFiles(directory=self.directory)
        self.not_found = not_found
        # Next.js compressed what it served; uvicorn does not. Web app files only, never the API.
        self.app = GZipMiddleware(self.serve, minimum_size=1024, compresslevel=6)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] not in ("GET", "HEAD")
            or _segments(scope["path"])[:1] == ["api"]
        ):
            await self.not_found(scope, receive, send)  # the API's own 404, exactly as before
            return
        await self.app(scope, receive, send)

    async def serve(self, scope: Scope, receive: Receive, send: Send) -> None:
        response = await self.respond(scope)
        await response(scope, receive, send)

    async def respond(self, scope: Scope) -> Response:
        path: str = scope["path"]
        query = scope.get("query_string", b"").decode("latin-1")
        parts = _segments(path)
        # Location headers are relative, so they stay right behind the HTTPS proxy.
        if len(parts) == 2 and parts[0] in LEGACY_DETAIL and UUID.fullmatch(parts[1]):
            target = f"/{parts[0]}/view?id={parts[1]}" + (f"&{query}" if query else "")
            return RedirectResponse(target, status_code=307)  # temporary: the move can be undone
        if any(s.startswith(".") and s != ".well-known" for s in parts):
            return await self.page_not_found()  # ".", ".." and dotfiles are never served
        canonical = "/" + "/".join(parts)
        if path != canonical:
            # One URL per page, as Next.js does: no trailing or repeated slashes. Built from the
            # non-empty segments, so it always starts with a single "/" and can never become
            # "//other.site", which a browser would follow off this site.
            target = quote(canonical) + (f"?{query}" if query else "")
            return RedirectResponse(target, status_code=308)
        found = await anyio.to_thread.run_sync(self.find, canonical[1:])
        if found is None:
            return await self.page_not_found()
        full_path, st = found
        cache = CACHE_FOREVER if path.startswith("/_next/static/") else CACHE_REVALIDATE
        headers = {"Cache-Control": cache, **SECURITY_HEADERS}
        response = FileResponse(full_path, stat_result=st, headers=headers)
        if self.files.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)  # keeps Cache-Control and ETag
        return response

    async def page_not_found(self) -> Response:
        found = await anyio.to_thread.run_sync(self.find, "404.html")
        if found is None:
            raise HTTPException(status_code=404)
        headers = {"Cache-Control": CACHE_REVALIDATE, **SECURITY_HEADERS}
        return FileResponse(found[0], status_code=404, stat_result=found[1], headers=headers)

    def find(self, rel: str) -> tuple[str, os.stat_result] | None:
        """The exported file for a URL path: / -> index.html, /events -> events.html,
        /events.txt and /_next/static/... -> the file itself. Regular files only."""
        for candidate in [rel, f"{rel}.html"] if rel else ["index.html"]:
            try:
                full_path, st = self.files.lookup_path(candidate)
            except (OSError, ValueError):  # name too long, NUL byte, unreadable
                continue
            if st is not None and stat.S_ISREG(st.st_mode):
                return full_path, st
        return None


def serve_frontend(app: FastAPI, directory: str) -> None:
    """Answer every request that no API route matched from the exported frontend."""
    app.router.default = Frontend(directory, not_found=app.router.default)
