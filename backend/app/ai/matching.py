"""Fuzzy, script-agnostic matching of spoken names to the org's records.

"पाटील", "Patil", "paatil" and "Patil sir" all reduce to the same phonetic key. A name is
only *matched* when one record is clearly best; several close records come back as
`ambiguous` so the assistant asks instead of guessing.
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from typing import Any, Literal

from rapidfuzz import fuzz
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.models import Account, Client, Event, TransactionCategory, Vendor
from app.models.events import ACTIVE_STATUSES

# --- Devanagari → Latin ---------------------------------------------------------------

_CONS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j",
    "झ": "jh", "ञ": "n", "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t",
    "थ": "th", "द": "d", "ध": "dh", "न": "n", "प": "p", "फ": "f", "ब": "b", "भ": "bh",
    "म": "m", "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v", "श": "sh", "ष": "sh",
    "स": "s", "ह": "h", "क़": "k", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "r", "ढ़": "rh",
    "फ़": "f", "य़": "y", "ऱ": "r",
}  # fmt: skip
_VOWELS = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri", "ए": "e",
    "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e",
}  # fmt: skip
_MATRAS = {
    "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai",
    "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e",
}  # fmt: skip
_VIRAMA = "्"
_NASAL = {"ं": "n", "ँ": "n", "ः": "h"}
_NUKTA = "़"
_SCHWA = "\u0259"
_SCHWA_DROP = re.compile(r"([aeiou\u0259][^aeiou\u0259\s]+)\u0259(?=[^aeiou\u0259\s]+[aeiou])")


def romanize(text: str) -> str:
    """Simple Devanagari transliteration, good enough for matching (not for display)."""
    text = unicodedata.normalize("NFC", text)
    out: list[str] = []
    chars = list(text)
    i = 0
    while i < len(chars):
        ch = chars[i]
        if i + 1 < len(chars) and chars[i + 1] == _NUKTA and ch + _NUKTA in _CONS:
            ch = ch + _NUKTA
            i += 1
        if ch in _CONS:
            out.append(_CONS[ch])
            nxt = chars[i + 1] if i + 1 < len(chars) else ""
            if nxt in _MATRAS:
                out.append(_MATRAS[nxt])
                i += 1
            elif nxt == _VIRAMA:
                i += 1
            elif "ऀ" <= nxt <= "ॿ" and nxt not in _NASAL:
                out.append(_SCHWA)  # inherent vowel inside a word
            elif nxt in _NASAL:
                out.append("a")
            # word-final inherent vowel is dropped (schwa deletion): "पाटील" → "paateel"
        elif ch in _VOWELS:
            out.append(_VOWELS[ch])
        elif ch in _NASAL:
            out.append(_NASAL[ch])
        elif ch in _MATRAS:
            out.append(_MATRAS[ch])
        elif ch == _VIRAMA:
            pass
        else:
            out.append(ch)
        i += 1
    word = "".join(out)
    # Medial schwa deletion: V C ə C V → V C C V ("deshəmukh" → "deshmukh").
    word = _SCHWA_DROP.sub(r"\1", word)
    return word.replace(_SCHWA, "a")


def phonetic(text: str) -> str:
    """Spelling-tolerant key: case, script, long vowels, aspiration and doubling removed."""
    t = romanize(text).lower()
    t = re.sub(r"[^a-z0-9 ]+", " ", t)
    for a, b in (
        ("aa", "a"), ("ee", "i"), ("ii", "i"), ("oo", "u"), ("uu", "u"), ("w", "v"),
        ("ph", "f"), ("z", "j"), ("q", "k"), ("ck", "k"), ("x", "ks"), ("y", "i"),
    ):  # fmt: skip
        t = t.replace(a, b)
    t = re.sub(r"([bcdgjklmnprstv])h", r"\1", t)  # kh→k, sh→s, bh→b …
    t = re.sub(r"(.)\1+", r"\1", t)  # doubled letters
    t = re.sub(r"(?<=[a-z])a\b", "", t)  # final schwa: "sharma"/"sharm" agree
    return re.sub(r"\s+", " ", t).strip()


# Words that describe a record but don't identify it ("Sharma *wedding*", "Patil *sir*").
STOPWORDS = {
    "the", "a", "an", "of", "for", "to", "from", "with", "and", "event", "events", "function",
    "party", "program", "programme", "wedding", "shaadi", "shadi", "vivah", "lagna", "lagn",
    "marriage", "reception", "birthday", "ka", "ki", "ke", "ko", "se", "me", "mein", "wala",
    "wale", "wali", "vala", "vale", "ji", "sir", "madam", "mam", "sahab", "saheb", "sahib", "bhai",
    "bhau", "tai", "family", "mr", "mrs", "ms", "shri", "smt", "client", "vendor",
    "लग्न", "लग्नासाठी", "लग्नाचे", "लग्नाच्या", "शादी", "शादीमें", "विवाह", "कार्यक्रम", "यांच्या", "यांचे",
    "यांना", "यांनी", "साठी", "चे", "ची", "च्या", "चा", "के", "की", "का", "को", "से", "में", "जी", "सर",
    "साहब", "साहेब", "वाले", "वाला", "वाल्याला", "भाऊ", "ताई", "परिवार", "कुटुंब", "इवेंट", "इव्हेंट",
}  # fmt: skip


def _core(text: str) -> str:
    words = [w for w in re.split(r"[\s,.;:!?()/-]+", text.lower()) if w]
    kept = [w for w in words if w not in STOPWORDS]
    return " ".join(kept or words)


# --- category, vendor-type and payment vocab ------------------------------------------

# phrase → default category name. Multi-word phrases are checked first.
CATEGORY_TERMS: dict[str, tuple[str, ...]] = {
    "Office expenses": (
        "light bill",
        "electricity bill",
        "bijli bill",
        "electricity",
        "bijli",
        "बिजली",
        "वीज",
        "वीजबिल",
        "office",
        "office rent",
        "rent",
        "kiraya",
        "किराया",
        "भाडे",
        "internet",
        "wifi",
        "phone bill",
        "mobile bill",
        "recharge",
        "stationery",
        "ऑफिस",
        "ऑफिसचे",
    ),
    "Catering": (
        "catering",
        "caterer",
        "caterers",
        "khana",
        "khaana",
        "food",
        "bhojan",
        "halwai",
        "केटरिंग",
        "केटरर",
        "केटरिंगवाले",
        "केटरिंगवाल्याला",
        "खाना",
        "जेवण",
        "भोजन",
        "हलवाई",
    ),
    "Decoration": (
        "decoration",
        "decorator",
        "decorators",
        "decor",
        "sajavat",
        "sajawat",
        "flowers",
        "phool",
        "सजावट",
        "डेकोरेशन",
        "डेकोरेटर",
        "फूल",
        "फुले",
        "सजावटवाले",
    ),
    "Venue": ("venue", "hall", "lawn", "lawns", "banquet", "हॉल", "लॉन", "मैदान", "वेन्यू"),
    "Photography": ("photo", "photos", "photographer", "photography", "फोटो", "फोटोग्राफर"),
    "Videography": ("video", "videographer", "videography", "drone", "वीडियो", "व्हिडिओ"),
    "Lighting": ("lighting", "lights", "light", "लाइट", "लाईट", "लाइटिंग"),
    "Sound and DJ": ("dj", "sound", "music", "band", "dhol", "डीजे", "साउंड", "बँड", "ढोल", "बैंड"),
    "Entertainment": ("anchor", "dancer", "dancers", "singer", "artist", "performer", "magician"),
    "Transportation": (
        "transport",
        "tempo",
        "truck",
        "gaadi",
        "gadi",
        "cab",
        "taxi",
        "travels",
        "bus",
        "petrol",
        "diesel",
        "fuel",
        "pickup",
        "गाड़ी",
        "गाडी",
        "टेम्पो",
        "पेट्रोल",
        "डीजल",
        "डिझेल",
    ),
    "Accommodation": ("room", "rooms", "stay", "accommodation", "कमरे", "रूम", "खोली"),
    "Marketing": ("marketing", "ads", "advertising", "instagram", "facebook", "banner", "flex"),
    "Staff and labour": (
        "staff",
        "labour",
        "labor",
        "mazdoor",
        "majdoor",
        "helper",
        "helpers",
        "salary",
        "pagar",
        "waiter",
        "waiters",
        "मजदूर",
        "कामगार",
        "पगार",
        "तनख्वाह",
        "सैलरी",
        "वेटर",
    ),
    "Equipment rental": (
        "generator",
        "tent",
        "chairs",
        "kursi",
        "rental",
        "equipment",
        "जनरेटर",
        "टेंट",
        "कुर्सी",
        "खुर्च्या",
    ),
    "Miscellaneous": ("tea", "chai", "snacks", "nashta", "चाय", "चहा", "नाश्ता", "misc"),
    "Event management fees": ("management fee", "management fees", "fees", "fee"),
    "Commission": ("commission", "कमिशन", "brokerage"),
}

VENDOR_TYPE_OF_CATEGORY = {
    "Catering": "caterer", "Decoration": "decorator", "Photography": "photographer",
    "Videography": "videographer", "Venue": "venue", "Sound and DJ": "dj_sound",
    "Lighting": "lighting", "Transportation": "transport", "Staff and labour": "labour",
    "Equipment rental": "equipment", "Entertainment": "entertainment",
}  # fmt: skip

METHOD_TERMS: dict[str, tuple[str, ...]] = {
    "cash": ("cash", "nakad", "naqad", "rokh", "rokhi", "नकद", "कैश", "कॅश", "रोख", "रोकड"),
    "upi": ("upi", "gpay", "google pay", "phonepe", "phone pe", "paytm", "bhim", "यूपीआई"),
    "bank_transfer": ("neft", "rtgs", "imps", "bank transfer", "transfer", "online", "बैंक"),
    "cheque": ("cheque", "check", "चेक", "धनादेश"),
    "card": ("card", "debit card", "credit card", "कार्ड"),
}


def _phrases(text: str) -> list[str]:
    words = [w for w in re.split(r"[\s,.;:!?()/-]+", text.lower()) if w]
    out = [" ".join(words[i : i + 2]) for i in range(len(words) - 1)]
    return out + words


def _contains_term(text: str, term: str) -> bool:
    if " " in term:
        return term in " ".join(re.split(r"[\s,.;:!?()/-]+", text.lower()))
    for w in re.split(r"[\s,.;:!?()/-]+", text.lower()):
        if w == term or (len(term) >= 4 and w.startswith(term) and not term.isascii()):
            return True
    return False


def category_hint(text: str) -> str | None:
    """Default category name implied by words in `text` (first, most specific wins)."""
    best: tuple[int, int, str] | None = None
    low = text.lower()
    for cat, terms in CATEGORY_TERMS.items():
        for term in terms:
            if _contains_term(text, term):
                pos = low.find(term)
                key = (-len(term.split()), pos if pos >= 0 else 10_000, cat)
                if best is None or key < best:
                    best = key
    return best[2] if best else None


def method_hint(text: str) -> str | None:
    for method, terms in METHOD_TERMS.items():
        if any(_contains_term(text, t) for t in terms):
            return method
    return None


# --- record resolution ----------------------------------------------------------------

Kind = Literal["event", "client", "vendor", "category", "account"]


@dataclass
class Candidate:
    id: uuid.UUID
    name: str
    score: float
    detail: str | None = None


@dataclass
class Resolution:
    status: Literal["matched", "ambiguous", "suggested", "none"]
    query: str
    match: Candidate | None = None
    candidates: list[Candidate] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "query": self.query,
            "match": {"id": str(self.match.id), "name": self.match.name} if self.match else None,
            "candidates": [
                {"id": str(c.id), "name": c.name, "detail": c.detail} for c in self.candidates
            ],
        }


def _records(
    db: Session, ctx: OrgContext, kind: Kind, category_kind: str | None
) -> list[tuple[uuid.UUID, str, list[str], str | None, float]]:
    """(id, display name, match strings, detail, bonus)."""
    rows: list[tuple[uuid.UUID, str, list[str], str | None, float]] = []
    if kind == "event":
        q = (
            select(Event, Client.name)
            .outerjoin(Client, Client.id == Event.client_id)
            .where(Event.org_id == ctx.org_id, Event.status != "cancelled")
        )
        for ev, cname in db.execute(q).all():
            when = ev.start_date.strftime("%-d %b %Y") if ev.start_date else "no date"
            bonus = 3.0 if ev.status in ACTIVE_STATUSES else 0.0
            rows.append((ev.id, ev.name, [ev.name, *ev.aliases], f"{when} · {cname or '—'}", bonus))
    elif kind == "client":
        for c in db.scalars(
            select(Client).where(Client.org_id == ctx.org_id, Client.is_active.is_(True))
        ):
            strings = [c.name, *c.aliases] + ([c.company] if c.company else [])
            rows.append((c.id, c.name, strings, c.city, 0.0))
    elif kind == "vendor":
        for v in db.scalars(
            select(Vendor).where(Vendor.org_id == ctx.org_id, Vendor.is_active.is_(True))
        ):
            rows.append((v.id, v.name, [v.name, *v.aliases], v.service_category, 0.0))
    elif kind == "category":
        q2 = select(TransactionCategory).where(
            TransactionCategory.org_id == ctx.org_id, TransactionCategory.is_active.is_(True)
        )
        if category_kind:
            q2 = q2.where(TransactionCategory.kind == category_kind)
        for cat in db.scalars(q2):
            rows.append((cat.id, cat.name, [cat.name], cat.kind, 0.0))
    else:
        for a in db.scalars(
            select(Account).where(
                Account.org_id == ctx.org_id,
                Account.is_money_account.is_(True),
                Account.is_active.is_(True),
            )
        ):
            rows.append((a.id, a.name, [a.name, a.system_key or ""], a.system_key, 0.0))
    return rows


def _score(query_key: str, target: str) -> float:
    t = phonetic(_core(target))
    if not t or not query_key:
        return 0.0
    if query_key == t:
        return 100.0
    q_tokens, t_tokens = set(query_key.split()), set(t.split())
    s = max(fuzz.WRatio(query_key, t), fuzz.ratio(query_key, t))
    if q_tokens and q_tokens <= t_tokens:
        s = max(s, 95.0)  # every spoken word is in the name ("sharma" ⊂ "rahul sharma")
    elif any(fuzz.ratio(a, b) >= 85 for a in q_tokens for b in t_tokens if len(a) >= 4):
        s = max(s, 86.0)
    return float(s)


def resolve(
    db: Session,
    ctx: OrgContext,
    kind: Kind,
    query: str | None,
    *,
    prefer_id: uuid.UUID | None = None,
    category_kind: str | None = None,
) -> Resolution:
    query = (query or "").strip()
    if not query:
        return Resolution("none", query)
    query_for_score = (category_hint(query) or query) if kind == "category" else query
    key = phonetic(_core(query_for_score))
    if len(key.replace(" ", "")) < 2:
        return Resolution("none", query)
    scored: list[Candidate] = []
    for rid, name, strings, detail, bonus in _records(db, ctx, kind, category_kind):
        s = max((_score(key, x) for x in strings if x), default=0.0)
        if s >= 60:
            if prefer_id and rid == prefer_id:
                bonus += 6
            scored.append(Candidate(rid, name, min(100.0, s + bonus), detail))
    scored.sort(key=lambda c: -c.score)
    if not scored:
        return Resolution("none", query)
    best = scored[0]
    close = [c for c in scored if c.score >= 80 and best.score - c.score < 6]
    exact = [c for c in scored if c.score >= 100]
    if len(exact) == 1 and (len(scored) == 1 or scored[1].score < 100):
        return Resolution("matched", query, best, scored[:3])
    if best.score >= 88 and len(close) <= 1:
        return Resolution("matched", query, best, scored[:3])
    if len(close) > 1:
        return Resolution("ambiguous", query, None, close[:5])
    if best.score >= 72:
        return Resolution("suggested", query, best, scored[:3])
    return Resolution("none", query, None, scored[:3])


def is_role_phrase(text: str) -> bool:
    """True for "decoration wale", "केटरिंगवाल्याला", "DJ wala" – a vendor *type*, not a name."""
    if not category_hint(text):
        return False
    words = [w for w in re.split(r"[\s,.;:!?()/-]+", text.lower()) if w and w not in STOPWORDS]
    rest = [
        w
        for w in words
        if not any(_contains_term(w, t) for ts in CATEGORY_TERMS.values() for t in ts)
    ]
    return not rest
