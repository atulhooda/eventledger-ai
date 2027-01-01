"""What the user actually said, used to check what the model claims they said.

A model can misread "साडेसहा हजार" as 5,500 or call any payment an "advance". Both read as
plausible on the review card, so they are checked here against the user's own words, for
whichever model is configured. None of this runs for edits made in the review card itself.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from rapidfuzz import fuzz

from app.ai.fmt import inr
from app.ai.matching import phonetic
from app.ai.normalize import find_amounts, has_unread_amount, tokens

# Compared by sound and loosely: "advance" alone has half a dozen Devanagari spellings. A false
# match only means the model's own reading stands.
ADVANCE = ("advans", "baian", "agau", "token", "tokan", "agrim", "peshgi")


def _means_advance(word: str) -> bool:
    w = phonetic(word).replace(" ", "")
    return w == "advance" or any(fuzz.ratio(w, a) >= 80 for a in ADVANCE)


@dataclass
class Said:
    now: str  # this turn
    before: list[str] = field(default_factory=list)  # recent user turns, any order
    # Known vendors named in this turn; a callable so the lookup runs only when it is needed.
    vendors: Callable[[], list[str]] = list

    def __post_init__(self) -> None:
        self._now = {a.paise: a.text for a in find_amounts(self.now)}
        self._before = {a.paise for t in self.before for a in find_amounts(t)}

    @property
    def one_amount(self) -> bool:
        return len(self._now) == 1

    def advance(self) -> bool:
        return any(_means_advance(w) for t in (self.now, *self.before) for w in tokens(t))

    def check_amount(
        self, p: dict[str, Any], fld: str, model: int | None, base: int | None = None,
        *, override: bool = True,
    ) -> int | None:  # fmt: skip
        """The amount to put on the draft, with a visible note when the user's words disagree.

        `base` is the figure being changed: "add 10 hazaar" legitimately gives base + 10,000.
        """
        if model is None or model in self._now or model in self._before:
            return model
        if has_unread_amount(self.now):  # can't be checked, so never pass it silently
            p.setdefault("_notes", []).append(
                {
                    "field": fld,
                    "code": "uncertain",
                    "message": f"Please check the amount: {inr(model)}",
                }
            )
            return model
        if not self._now:
            return model
        if base is not None and any(model in (base + a, base - a) for a in self._now):
            return model
        heard, text = next(iter(self._now.items()))
        only = len(self._now) == 1
        p["_notes"] = [n for n in p.get("_notes", []) if n.get("code") != "heard_amount"]
        p["_notes"].append(
            {
                "field": fld,
                "code": "heard_amount",
                "message": f"Heard “{text if only else self.now[:120]}”"
                + (f" = {inr(heard)}" if only else "")
                + f" (assistant read {inr(model)}). Please check the amount.",
                "params": {
                    "spoken": text if only else ", ".join(self._now.values()),
                    "heard": ", ".join(inr(a) for a in self._now),
                    "read": inr(model),
                },
            }
        )
        return heard if only and override else model


def payment_date(iso: date | None, spoken: date | None, today: date) -> date | None:
    """Two readings of when money moved. It already moved, so a future date loses."""
    if iso and spoken and iso != spoken:
        if spoken <= today:
            return spoken
        return iso
    return iso or spoken
