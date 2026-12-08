"""An in-process sliding-window counter whose memory stays bounded.

Fine for a single instance; swap for Redis if the API is scaled horizontally.
"""

import threading
import time
from collections import deque
from collections.abc import Callable, Iterable


class SlidingWindow:
    """Timestamps per key, kept for ``window_s`` seconds.

    A key whose timestamps have all expired is deleted when it is next touched. Once the map
    holds ``sweep_at`` keys, a new key also triggers a sweep of every expired key, when the map
    has doubled since the last sweep or a whole window has passed since it. So a flood of live
    keys costs amortised O(1) per call, not O(n), and expired keys never outlive the next
    sweep, which comes at most one window after the flood ends (at the next new key).
    """

    def __init__(
        self,
        window_s: float,
        sweep_at: int = 10_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.window_s = window_s
        self.clock = clock
        self.sweep_at = sweep_at
        self._next_sweep = sweep_at
        self._last_sweep = float("-inf")
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def __len__(self) -> int:
        return len(self._hits)

    def _prune(self, key: str, now: float) -> deque[float] | None:
        q = self._hits.get(key)
        if q is None:
            return None
        while q and now - q[0] > self.window_s:
            q.popleft()
        if not q:
            del self._hits[key]
            return None
        return q

    def _sweep(self, now: float) -> None:
        for key in list(self._hits):
            self._prune(key, now)
        self._next_sweep = max(self.sweep_at, 2 * len(self._hits))
        self._last_sweep = now

    def _add(self, key: str, now: float) -> None:
        q = self._hits.get(key)
        if q is None:
            # Sweep before inserting: the sweep deletes empty deques, the new one included.
            n = len(self._hits)
            if n >= self._next_sweep or (
                n >= self.sweep_at and now - self._last_sweep > self.window_s
            ):
                self._sweep(now)
            q = self._hits[key] = deque()
        q.append(now)

    def count(self, key: str, now: float | None = None) -> int:
        now = self.clock() if now is None else now
        with self._lock:
            q = self._prune(key, now)
            return len(q) if q else 0

    def add(self, key: str, now: float | None = None) -> None:
        now = self.clock() if now is None else now
        with self._lock:
            self._prune(key, now)
            self._add(key, now)

    def allow(self, checks: Iterable[tuple[str, int]], now: float | None = None) -> bool:
        """Record one hit on every key if each is under its limit; otherwise record nothing.

        A limit of 0 or less means that key is not limited (and not counted).
        """
        now = self.clock() if now is None else now
        live = [(k, lim) for k, lim in checks if lim > 0]
        with self._lock:
            for key, limit in live:
                q = self._prune(key, now)
                if q is not None and len(q) >= limit:
                    return False
            for key, _ in live:
                self._add(key, now)
            return True

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()
            self._next_sweep = self.sweep_at
            self._last_sweep = float("-inf")
