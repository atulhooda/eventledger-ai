"""Offline assistant: a deterministic, rule-based stand-in used when Gemini is not
configured or is failing. It is NOT an AI model and the UI labels it "Basic mode".

It understands the common patterns of a spoken day-update in English, Hinglish, Hindi and
Marathi – "X ko 25 hazaar diye", "Y se 2 lakh advance aaya", "office ka bijli bill 3500",
simple questions ("is mahine kitna profit hua?") and "open …" – and turns them into the
same tool calls the LLM would make, so every result still goes through drafts and review.
"""

from __future__ import annotations

import json
import re
import uuid
from dataclasses import dataclass
from datetime import date
from typing import Any

from rapidfuzz import fuzz

from app.ai import matching
from app.ai.llm import FunctionCall, LlmResult
from app.ai.normalize import MONTHS, detect_language, find_amounts, parse_date, tokens


@dataclass
class LexEntry:
    kind: str  # event | client | vendor
    id: uuid.UUID
    name: str
    keys: list[list[str]]  # phonetic core tokens per name/alias
    client_name: str | None = None
    start: date | None = None


IN_WORDS = {
    "aaya", "aaye", "aayi", "aya", "aye", "ayi", "mila", "mile", "mili", "received", "receive",
    "got", "credited", "jama", "aaya.", "आया", "आए", "आई", "मिला", "मिले", "मिली", "आले", "आला",
    "आली", "मिळाले", "मिळाला", "मिळाली", "जमा", "दिलेत", "advance-aaya",
}  # fmt: skip
OUT_WORDS = {
    "diya", "diye", "di", "dia", "die", "dena", "paid", "pay", "gave", "given", "spent", "spend",
    "kharcha", "kharch", "bhara", "bhare", "bhari", "chukaya", "chukaye", "दिया", "दिए", "दी",
    "दिये", "दिले", "दिला", "दिली", "भरले", "भरला", "भरली", "खर्च", "चुकाए", "चुकवले", "kharchya",
}  # fmt: skip
ADVANCE_WORDS = {
    "advance",
    "एडवांस",
    "ऍडव्हान्स",
    "अॅडव्हान्स",
    "बयाना",
    "आगाऊ",
    "agau",
    "bayana",
    "token",
}
EVENT_WORDS = {
    "event",
    "function",
    "program",
    "programme",
    "shaadi",
    "wedding",
    "booking",
    "इवेंट",
    "इव्हेंट",
    "कार्यक्रम",
    "लग्न",
    "शादी",
    "बुकिंग",
    "sangeet",
    "reception",
}
CONFIRM_WORDS = {
    "confirm",
    "confirmed",
    "book",
    "booked",
    "nakki",
    "fix",
    "final",
    "pakka",
    "पक्का",
    "नक्की",
    "ठरला",
    "ठरले",
    "कन्फर्म",
    "बुक",
}
QUESTION_WORDS = {
    "kitna", "kitni", "kitne", "kya", "kaun", "kaunsa", "konsa", "kis", "kaha", "kahan", "how",
    "what", "which", "who", "show", "batao", "bataiye", "tell", "list", "कितना", "कितनी", "कितने",
    "क्या", "कौन", "कहाँ", "कहां", "किती", "काय", "कोणत्या", "कुठल्या", "कोणता", "कोणाचे", "कुठे",
    "सांगा", "बताओ", "दाखवा", "kiti", "kay", "sanga",
}  # fmt: skip
OPEN_WORDS = {
    "open",
    "khol",
    "kholo",
    "kholiye",
    "dikhao",
    "dikhaiye",
    "go",
    "उघडा",
    "दाखवा",
    "खोलो",
    "दिखाओ",
    "dakhva",
    "ughda",
}
PAGE_WORDS = {
    "transactions": "transactions", "entries": "transactions", "hisaab": "transactions",
    "reports": "reports", "report": "reports", "रिपोर्ट": "reports", "calendar": "calendar",
    "कैलेंडर": "calendar", "settings": "settings", "dashboard": "dashboard", "events": "events",
    "clients": "clients", "vendors": "vendors", "होम": "dashboard",
}  # fmt: skip
PART_OF = ("usme se", "usmein se", "isme se", "ismein se", "is me se", "us me se", "of which",
           "out of which", "उसमें से", "इसमें से", "त्यातले", "त्यापैकी", "त्यातून")  # fmt: skip
SPLIT_RE = re.compile(
    r"[.;!?।\n]+|,|\b(?:aur|and|then|phir|fir|uske baad|also|tatha)\b|\s(?:और|आणि|तसेच|मग|फिर)\s",
    re.IGNORECASE,
)


def _ptoks(text: str) -> list[str]:
    return [p for p in matching.phonetic(text).split() if p]


def build_lexicon(rows: list[LexEntry]) -> list[LexEntry]:
    return rows


def spot(text: str, lex: list[LexEntry], kinds: tuple[str, ...]) -> list[tuple[float, LexEntry]]:
    """Known names mentioned in `text`, best first."""
    words = _ptoks(text)
    hits: list[tuple[float, LexEntry]] = []
    for e in lex:
        if e.kind not in kinds:
            continue
        best = 0.0
        for key in e.keys:
            if not key:
                continue
            got = 0
            for k in key:
                if any(w == k or (len(k) >= 4 and fuzz.ratio(w, k) >= 85) for w in words):
                    got += 1
            if got:
                best = max(best, got / len(key) - (0.01 * len(key)))
        if best >= 0.45:
            hits.append((best, e))
    hits.sort(key=lambda h: -h[0])
    return hits


def name_of(hits: list[tuple[float, LexEntry]], text: str) -> str | None:
    """The best hit's name, or, when two names fit about equally, the words as spoken so the
    backend reports the ambiguity instead of this planner silently picking one."""
    if not hits:
        return None
    if len(hits) > 1 and hits[1][0] >= hits[0][0] - 0.05:
        keys = {k for key in hits[0][1].keys for k in key}
        said = [w for w in text.split() if (p := _ptoks(w)) and p[0] in keys]
        if said:
            return " ".join(said)
    return hits[0][1].name


def _has(words: set[str], vocab: set[str]) -> bool:
    return bool(words & vocab) or any(
        w.startswith(tuple(v for v in vocab if len(v) > 4)) for w in words
    )


def _period(text: str) -> dict[str, Any]:
    t = " " + text.lower() + " "
    pairs = [
        (
            (
                "pichhle mahine",
                "pichle mahine",
                "last month",
                "पिछले महीने",
                "मागच्या महिन्यात",
                "गेल्या महिन्यात",
            ),
            "last_month",
        ),
        (
            (
                "is mahine",
                "iss mahine",
                "this month",
                "इस महीने",
                "या महिन्यात",
                "ह्या महिन्यात",
                "महिन्यात",
            ),
            "this_month",
        ),
        (("aaj", " today", "आज"), "today"),
        (("is hafte", "this week", "इस हफ्ते", "या आठवड्यात"), "this_week"),
        (("is saal", "this year", "financial year", " fy", "इस साल", "या वर्षी"), "this_fy"),
    ]
    for keys, p in pairs:
        if any(k in t for k in keys):
            return {"period": p}
    return {}


def _months(text: str, today: date) -> list[str]:
    out = []
    for tok in tokens(text):
        if tok in MONTHS and len(tok) > 2:
            m = MONTHS[tok]
            y = today.year if m <= today.month else today.year - 1
            out.append(f"{y}-{m:02d}")
    return list(dict.fromkeys(out))


class OfflineProvider:
    name = "offline"
    model = "rules-v1"

    def __init__(
        self,
        lexicon: list[LexEntry],
        today: date,
        page_event: LexEntry | None = None,
        focus_event: str | None = None,
    ):
        self.lex = lexicon
        self.today = today
        self.page_event = page_event
        self.focus_event = focus_event

    # -- Provider interface ------------------------------------------------------------

    def generate(
        self,
        *,
        system: str,
        contents: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        json_schema: dict[str, Any] | None = None,
        model: str | None = None,
    ) -> LlmResult:
        last = contents[-1] if contents else {"parts": []}
        responses = [
            p["functionResponse"] for p in last.get("parts", []) if "functionResponse" in p
        ]
        user_text = _last_user_text(contents)
        if responses:
            text = compose_reply(responses, user_text)
            return _result(text=text)
        calls = self.plan(user_text)
        if not calls:
            return _result(text=_say(user_text, "help"))
        return _result(calls=calls)

    # -- planning -----------------------------------------------------------------------

    def plan(self, text: str) -> list[FunctionCall]:
        words = set(tokens(text))
        amounts = find_amounts(text)
        has_money_verb = _has(words, IN_WORDS | OUT_WORDS)
        if _has(words, OPEN_WORDS) and not amounts:
            nav = self._navigate(text, words)
            if nav:
                return [nav]
        if (_has(words, QUESTION_WORDS) or text.strip().endswith("?")) and not (
            amounts and has_money_verb
        ):
            q = self._question(text, words)
            if q:
                return q
        calls: list[FunctionCall] = []
        carry_event: str | None = None
        for clause in [c.strip() for c in SPLIT_RE.split(text) if c and c.strip()]:
            if self._merge_part_payment(clause, calls):
                continue
            call, carry_event = self._clause(clause, carry_event)
            if call:
                calls.append(call)
        return calls

    def _merge_part_payment(self, clause: str, calls: list[FunctionCall]) -> bool:
        """ "bill 80 hazaar tha, usme se 30 hazaar diye" → one bill with 30k paid now."""
        low = clause.lower()
        if not calls or not any(low.startswith(p) for p in PART_OF):
            return False
        prev = calls[-1].args
        amounts = find_amounts(clause)
        if (
            calls[-1].name != "draft_transaction"
            or prev.get("kind") != "expense"
            or "paid_now" in prev
            or len(amounts) != 1
            or spot(clause, self.lex, ("vendor",))
            or (
                matching.category_hint(clause)
                and matching.category_hint(clause) != prev.get("category")
            )
        ):
            return False
        if amounts[0].paise >= int(prev["amount"] * 100):
            return False
        prev["paid_now"] = amounts[0].paise / 100
        method = matching.method_hint(clause)
        if method:
            prev["payment_method"] = method
        return True

    def _event_in(self, text: str) -> LexEntry | None:
        hits = spot(text, self.lex, ("event",))
        if hits and (len(hits) == 1 or hits[0][0] - hits[1][0] >= 0.2):
            return hits[0][1]
        if hits:
            return hits[0][1]
        return None

    def _clause(
        self, clause: str, carry_event: str | None
    ) -> tuple[FunctionCall | None, str | None]:
        words = set(tokens(clause))
        amounts = find_amounts(clause)
        ev = self._event_in(clause)
        event_name = ev.name if ev else None
        is_in = _has(words, IN_WORDS)
        is_out = _has(words, OUT_WORDS) or " ko " in f" {clause.lower()} "
        if not amounts:
            return None, event_name or carry_event
        # new event booking ("ek corporate event confirm hua, budget 5 lakh")
        if _has(words, EVENT_WORDS) and _has(words, CONFIRM_WORDS) and not ev:
            return self._new_event(clause, words, amounts), carry_event
        method = matching.method_hint(clause)
        date_ = parse_date(clause, self.today, "past")
        args: dict[str, Any] = {
            "amount": amounts[0].paise / 100,
            "amount_spoken": amounts[0].text,
            "description": clause[:120],
        }
        if date_:
            args["date"] = date_.isoformat()
        if method:
            args["payment_method"] = method
        advance = _has(words, ADVANCE_WORDS)
        if is_in and not (is_out and not is_in):
            client_hits = spot(clause, self.lex, ("client",))
            client = name_of(client_hits, clause)
            if not client and ev and ev.client_name:
                client = ev.client_name
            args.update(kind="payment_in", as_advance=advance)
            if client:
                args["client"] = client
            if ev:
                args["event"] = ev.name
            elif client:
                own = [e for e in self.lex if e.kind == "event" and e.client_name == client]
                if len(own) == 1:
                    args["event"] = own[0].name
            return FunctionCall("draft_transaction", args), event_name or carry_event
        # money out
        vendor_hits = spot(clause, self.lex, ("vendor",))
        category = matching.category_hint(clause)
        role = None
        if not vendor_hits and category:
            role = clause
        if vendor_hits and advance:
            args.update(kind="payment_out", as_advance=True, vendor=name_of(vendor_hits, clause))
        else:
            args["kind"] = "expense"
            if vendor_hits:
                args["vendor"] = name_of(vendor_hits, clause)
            elif role:
                args["vendor"] = _role_words(clause)
            if category:
                args["category"] = category
        if len(amounts) > 1 and is_out:
            # "bill 50 hazaar ka tha, 20 hazaar diye" → partial payment
            args["amount"] = max(a.paise for a in amounts) / 100
            args["amount_spoken"] = max(amounts, key=lambda a: a.paise).text
            args["paid_now"] = min(a.paise for a in amounts) / 100
        overhead = category in ("Office expenses", "Staff and labour", "Marketing")
        use_event = event_name or (None if overhead else carry_event)
        if not use_event and not overhead and self.page_event:
            use_event = self.page_event.name
        if use_event:
            args["event"] = use_event
        return FunctionCall("draft_transaction", args), event_name or carry_event

    def _new_event(self, clause: str, words: set[str], amounts: list[Any]) -> FunctionCall:
        etype = "other"
        for t, keys in (
            ("corporate", ("corporate", "office", "company", "कॉर्पोरेट")),
            ("wedding", ("wedding", "shaadi", "लग्न", "शादी", "vivah")),
            ("birthday", ("birthday", "वाढदिवस", "जन्मदिन")),
            ("conference", ("conference", "seminar")),
            ("concert", ("concert", "show")),
        ):
            if any(k in clause.lower() for k in keys):
                etype = t
                break
        when = parse_date(clause, self.today, "future")
        name = f"{etype.title()} event" + (f" {when.strftime('%-d %b')}" if when else "")
        args: dict[str, Any] = {"name": name, "event_type": etype, "status": "confirmed"}
        if when:
            args["date"] = when.isoformat()
        low = clause.lower()
        if amounts:
            key = (
                "contract_value"
                if any(k in low for k in ("contract", "package", "deal", "fees"))
                else "budget"
            )
            args[key] = amounts[0].paise / 100
        client_hits = spot(clause, self.lex, ("client",))
        if client_hits:
            args["client"] = client_hits[0][1].name
        return FunctionCall("draft_event", args)

    def _navigate(self, text: str, words: set[str]) -> FunctionCall | None:
        args: dict[str, Any] = {}
        ev = self._event_in(text)
        cat = matching.category_hint(text)
        if ev:
            args = {"page": "event", "event": ev.name}
            if cat:
                args.update(category=cat)
            elif _has(words, {"kharcha", "expenses", "खर्च", "expense"}):
                args.update(tab="expenses")
            return FunctionCall("navigate", args)
        for kind in ("client", "vendor"):
            hits = spot(text, self.lex, (kind,))
            if hits:
                return FunctionCall("navigate", {"page": kind, kind: hits[0][1].name})
        for w in words:
            if w in PAGE_WORDS:
                return FunctionCall("navigate", {"page": PAGE_WORDS[w]})
        return None

    def _question(self, text: str, words: set[str]) -> list[FunctionCall] | None:
        low = text.lower()
        ev = self._event_in(text)
        if (
            not ev
            and self.focus_event
            and any(
                k in low
                for k in ("usme", "usmein", "isme", "ismein", "उसमें", "त्यात", "यात", "that event")
            )
        ):
            ev_name: str | None = self.focus_event
        else:
            ev_name = ev.name if ev else None
        cat = matching.category_hint(text)
        per = _period(text)
        months = _months(text, self.today)
        if len(months) >= 2 and any(k in low for k in ("compare", "tulna", "तुलना", "vs", "versus")):
            metric = (
                "revenue" if any(k in low for k in ("revenue", "income", "kamai")) else "expenses"
            )
            return [
                FunctionCall(
                    "compare_months", {"metric": metric, "month_a": months[0], "month_b": months[1]}
                )
            ]
        if any(
            k in low
            for k in (
                "profitable",
                "sabse zyada profit",
                "most profit",
                "best event",
                "सबसे ज्यादा मुनाफा",
                "सर्वात जास्त नफा",
            )
        ):
            return [FunctionCall("compare_events", {"by": "profit", "limit": 5})]
        if any(k in low for k in ("budget se", "over budget", "budget से", "बजेटपेक्षा")) and ev_name:
            return [FunctionCall("get_event_summary", {"event": ev_name})]
        if any(k in low for k in ("profit", "munafa", "मुनाफा", "नफा", "फायदा", "kamaya", "kamai")):
            args: dict[str, Any] = {**per}
            if ev_name:
                args["event"] = ev_name
            if months and not per:
                args["month"] = months[0]
            return [FunctionCall("get_profit_loss", args)]
        if any(
            k in low
            for k in (
                "baki",
                "baaki",
                "pending",
                "outstanding",
                "बाकी",
                "येणे",
                "udhaar",
                "owe",
                "to pay",
                "pay vendors",
                "to receive",
                "receivable",
                "lene",
                "dene",
                "देणे",
                "payable",
                "due",
                "chukane",
            )
        ):
            side = (
                "payable"
                if any(k in low for k in ("vendor", "dene", "देणे", "pay", "chukane", "देना", "द्यायचे"))
                else "receivable"
            )
            args = {"side": side}
            if any(k in low for k in ("next week", "agle hafte", "अगले हफ्ते", "पुढच्या आठवड्यात")):
                args["due_within_days"] = 7
            return [FunctionCall("get_outstanding", args)]
        if any(k in low for k in ("balance", "bank me", "cash kitna", "शिल्लक", "बैलेंस", "बँकेत")):
            return [FunctionCall("get_balances", {})]
        if any(k in low for k in ("upcoming", "aane wale", "agle event", "आने वाले", "पुढचे")):
            return [FunctionCall("list_events", {"which": "upcoming"})]
        if any(k in low for k in ("review", "summary", "aaj ka hisaab", "दिवसाचा", "आज का हिसाब")):
            return [FunctionCall("get_daily_review", {})]
        asks_amount = cat and any(
            k in low for k in ("kitna", "kitne", "how much", "कितना", "कितने", "किती")
        )
        if asks_amount or any(
            k in low for k in ("kharcha", "kharch", "expense", "spent", "खर्च", "कहाँ", "kaha", "कुठे")
        ):
            if ev_name and not cat:
                return [FunctionCall("get_event_summary", {"event": ev_name})]
            args = {"kind": "expense", **per}
            if ev_name:
                args["event"] = ev_name
            if cat:
                args["category"] = cat
            return [FunctionCall("get_spending_by_category", args)]
        if ev_name:
            return [FunctionCall("get_event_summary", {"event": ev_name})]
        return None


def _role_words(clause: str) -> str:
    """The words around the category term: "decoration wale", "केटरिंगवाल्याला"."""
    hint = matching.category_hint(clause) or ""
    for term in matching.CATEGORY_TERMS.get(hint, ()):
        for w in re.split(r"\s+", clause):
            if term in w.lower():
                return w
    return hint


def _last_user_text(contents: list[dict[str, Any]]) -> str:
    for c in reversed(contents):
        if c.get("role") == "user":
            texts = [p["text"] for p in c.get("parts", []) if "text" in p]
            if texts:
                return " ".join(texts)
    return ""


def _result(text: str = "", calls: list[FunctionCall] | None = None) -> LlmResult:
    parts: list[dict[str, Any]] = []
    if text:
        parts.append({"text": text})
    for c in calls or []:
        parts.append({"functionCall": {"name": c.name, "args": c.args}})
    return LlmResult(
        content={"role": "model", "parts": parts}, calls=calls or [], text=text, model="rules-v1"
    )


# ---------------------------------------------------------------- replies


def _lang(text: str) -> str:
    lang = detect_language(text)
    if lang == "en":
        hinglish = {
            "hai",
            "kya",
            "ka",
            "ki",
            "ko",
            "diye",
            "diya",
            "aaya",
            "kitna",
            "mein",
            "se",
            "kar",
            "hua",
            "tha",
            "wale",
            "ke",
            "kal",
            "aaj",
        }
        if len(set(text.lower().split()) & hinglish) >= 2:
            return "hinglish"
    return lang


PHRASES: dict[str, dict[str, str]] = {
    "help": {
        "en": "I'm in basic mode (no AI model connected). I can note payments like “paid "
              "decorator 25,000 for Sharma wedding”, and answer simple questions about profit, "
              "dues and events.",
        "hinglish": "Abhi basic mode hai (AI model connected nahi). Aap bol sakte hain jaise "
                    "“Sharma wedding ke decorator ko 25 hazaar diye”, ya profit/baaki paise pooch "
                    "sakte hain.",
        "hi": "अभी बेसिक मोड है (AI मॉडल जुड़ा नहीं है)। आप बोल सकते हैं जैसे “शर्मा वेडिंग के डेकोरेटर को "
              "25 हज़ार दिए”, या मुनाफा/बाकी पैसे पूछ सकते हैं।",
        "mr": "सध्या बेसिक मोड आहे (AI मॉडेल जोडलेले नाही). तुम्ही म्हणू शकता “पाटील लग्नासाठी केटररला "
              "पन्नास हजार दिले”, किंवा नफा/बाकी पैसे विचारू शकता.",
    },
    "confirm": {
        "en": "Shall I save {n}?", "hinglish": "Kya main {n} save kar doon?",
        "hi": "क्या मैं {n} सेव कर दूँ?", "mr": "{n} नोंदवू का?",
    },
    "entries": {"en": "these", "hinglish": "ye entries", "hi": "ये एंट्री", "mr": "या नोंदी"},
    "entry": {"en": "this", "hinglish": "ye entry", "hi": "ये एंट्री", "mr": "ही नोंद"},
    "need": {"en": "I need a little more:", "hinglish": "Thoda aur batana hoga:",
             "hi": "थोड़ी और जानकारी चाहिए:", "mr": "थोडी अजून माहिती हवी:"},
    "opening": {"en": "Opening {x}.", "hinglish": "{x} khol raha hoon.", "hi": "{x} खोल रहा हूँ।",
                "mr": "{x} उघडत आहे."},
    "sorry": {"en": "Sorry — {x}", "hinglish": "Maaf kijiye — {x}", "hi": "माफ़ कीजिए — {x}",
              "mr": "माफ करा — {x}"},
}  # fmt: skip


def _say(user_text: str, key: str, **kw: Any) -> str:
    lang = _lang(user_text)
    return PHRASES[key].get(lang, PHRASES[key]["en"]).format(**kw)


def compose_reply(responses: list[dict[str, Any]], user_text: str) -> str:
    lines: list[str] = []
    ready = 0
    questions: list[str] = []
    for r in responses:
        name, res = r.get("name"), r.get("response") or {}
        if "error" in res:
            lines.append(_say(user_text, "sorry", x=res["error"]))
        elif res.get("needs_clarification"):
            lines.append(f"{res['needs_clarification']} {', '.join(res.get('options', []))}")
        elif res.get("not_found"):
            lines.append(res["not_found"])
        elif "draft_id" in res:
            lines.append(f"• {res['summary']}")
            if res["status"] == "ready":
                ready += 1
            questions += res.get("questions", [])
        elif name == "navigate":
            lines.append(_say(user_text, "opening", x=res.get("opened", "")))
        else:
            lines.append(_summarise(name or "", res))
    if questions:
        lines.append(_say(user_text, "need") + " " + " ".join(dict.fromkeys(questions)))
    elif ready:
        n = _say(user_text, "entries" if ready > 1 else "entry")
        lines.append(_say(user_text, "confirm", n=n))
    return "\n".join(x for x in lines if x)


def _summarise(name: str, res: dict[str, Any]) -> str:
    if name == "get_profit_loss":
        m = f" ({res['margin']})" if res.get("margin") else ""
        return (
            f"{res['period']}: revenue {res['revenue']}, expenses {res['expenses']}, "
            f"profit {res['profit']}{m}."
        )
    if name == "get_event_summary":
        s = (
            f"{res['event']}: spent {res['spent']} of budget {res['budget']}, "
            f"profit {res['profit']}."
        )
        if res.get("over_budget_by"):
            s += f" Over budget by {res['over_budget_by']}."
        return s
    if name == "get_outstanding":
        top = ", ".join(f"{p['name']} {p['amount']}" for p in res.get("by_party", [])[:3])
        return f"Total {res['total']} across {res['count']} bills. {top}".strip()
    if name == "get_balances":
        return (
            "; ".join(f"{a['name']} {a['balance']}" for a in res["accounts"])
            + f". Total {res['total']}."
        )
    if name == "get_spending_by_category":
        top = ", ".join(f"{c['name']} {c['amount']}" for c in res["categories"][:4])
        return f"{res['period']}: total {res['total']}. {top}".strip()
    if name == "compare_events":
        return "; ".join(f"{r['event']} {r['profit']}" for r in res["ranking"][:5])
    if name == "list_events":
        return "; ".join(f"{e['name']} ({e['date']})" for e in res["events"][:6]) or "No events."
    if name == "compare_months":
        keys = [k for k in res if k not in ("difference", "direction", "biggest_category_changes")]
        return " vs ".join(f"{k} {res[k]}" for k in keys) + f" (difference {res['difference']})."
    if name == "get_daily_review":
        return (
            f"Today: income {res['income']['total']}, expenses {res['expenses']['total']}, "
            f"received {res['payments_received']['total']}, paid {res['payments_made']['total']}. "
            f"Due to receive this week {res['to_receive_this_week']['total']}, to pay "
            f"{res['to_pay_this_week']['total']}."
        )
    return json.dumps(res, ensure_ascii=False, default=str)[:400]
