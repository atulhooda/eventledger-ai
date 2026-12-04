"""Deterministic language layer: Indian amounts, dates, yes/no, names. No DB, no network."""

import uuid
from datetime import date

import pytest

from app.ai.fmt import inr
from app.ai.matching import category_hint, is_role_phrase, method_hint, phonetic
from app.ai.normalize import classify_reply, detect_language, find_amounts, parse_date
from app.ai.offline import LexEntry, OfflineProvider

TODAY = date(2026, 12, 4)  # a Friday


@pytest.mark.parametrize(
    ("text", "rupees"),
    [
        ("Kal Sharma wedding mein decoration wale ko 25 hazaar diye the.", [25_000]),
        ("आज पाटील यांच्या लग्नासाठी केटरिंगवाल्याला पन्नास हजार रुपये दिले.", [50_000]),
        ("कल शर्मा की शादी में डेकोरेशन वाले को पच्चीस हज़ार दिए", [25_000]),
        (
            "Rahul se 2 lakh advance aaya aur usme se 30 thousand venue wale ko de diye",
            [200_000, 30_000],
        ),
        ("office ka electricity bill 3500 tha", [3_500]),
        ("dhai lakh", [250_000]),
        ("sava do lakh", [225_000]),
        ("paune do lakh", [175_000]),
        ("साडेतीन लाख", [350_000]),
        ("दीड लाख", [150_000]),
        ("दोन लाख पंचवीस हजार", [225_000]),
        ("2 lakh 50 hazaar", [250_000]),
        ("₹1,50,000", [150_000]),
        ("25k", [25_000]),
        ("2.5L", [250_000]),
        ("1.2 cr", [12_000_000]),
        ("do sau pachas rupaye", [250]),
        ("rs 499.50", [499.5]),
        ("२५ हज़ार", [25_000]),
        ("5 baje 2000 diye", [2_000]),
    ],
)
def test_spoken_amounts(text: str, rupees: list[float]) -> None:
    assert [a.paise / 100 for a in find_amounts(text)] == rupees


@pytest.mark.parametrize(
    "text", ["20 dec ko 300 guests", "Saturday ko 5 baje", "do log aaye", "4 dec 2026"]
)
def test_numbers_that_are_not_money(text: str) -> None:
    assert find_amounts(text) == []


def test_amounts_are_integer_paise() -> None:
    [a] = find_amounts("rs 499.50")
    assert isinstance(a.paise, int) and a.paise == 49_950


@pytest.mark.parametrize(
    ("text", "prefer", "expected"),
    [
        ("kal", "past", date(2026, 12, 3)),
        ("काल", "past", date(2026, 12, 3)),
        ("कल", "past", date(2026, 12, 3)),
        ("aaj", "past", TODAY),
        ("parso", "past", date(2026, 12, 2)),
        ("Saturday ke liye", "future", date(2026, 12, 5)),
        ("शनिवार", "future", date(2026, 12, 5)),
        ("pichhle somvar", "past", date(2026, 11, 30)),
        ("20 dec", "future", date(2026, 12, 20)),
        ("4/11", "past", date(2026, 11, 4)),
        ("udya", "past", date(2026, 12, 5)),
    ],
)
def test_spoken_dates(text: str, prefer: str, expected: date) -> None:
    assert parse_date(text, TODAY, prefer) == expected


@pytest.mark.parametrize(
    "text",
    ["yes", "Haan", "haan kar do", "हाँ", "हो", "नोंद करा", "theek hai bhai", "ok", "confirm",
     "sab save kar do", "kar do", "हो करा"],
)  # fmt: skip
def test_yes(text: str) -> None:
    assert classify_reply(text) == "yes"


@pytest.mark.parametrize("text", ["no", "nahi", "cancel", "रहने दो", "नको", "रद्द करा"])
def test_no(text: str) -> None:
    assert classify_reply(text) == "no"


@pytest.mark.parametrize(
    "text",
    [
        "haan but 30 hazaar",
        "haan Sharma wedding",
        "yes the catering one was 40000",
        "what was the total?",
        "haan, aur ek entry bhi hai",
    ],
)
def test_replies_with_content_are_not_authorisation(text: str) -> None:
    assert classify_reply(text) is None


def test_language_detection() -> None:
    assert detect_language("आज पाटील यांच्या लग्नासाठी केटरिंगवाल्याला पन्नास हजार रुपये दिले") == "mr"
    assert detect_language("कल शर्मा की शादी में 25 हज़ार दिए") == "hi"
    assert detect_language("kal 25 hazaar diye") == "en"


def test_phonetic_keys_match_across_scripts() -> None:
    assert phonetic("पाटील") == phonetic("Patil") == phonetic("paatil")
    assert phonetic("शर्मा") == phonetic("Sharma")
    assert phonetic("देशमुख") == phonetic("Deshmukh")


def test_vocabularies() -> None:
    assert category_hint("office ka electricity bill") == "Office expenses"
    assert category_hint("light bill bhara") == "Office expenses"
    assert category_hint("केटरिंगवाल्याला दिले") == "Catering"
    assert category_hint("DJ wale ko") == "Sound and DJ"
    assert method_hint("50 hazaar cash diye") == "cash"
    assert method_hint("gpay kiya") == "upi"
    assert method_hint("रोख दिले") == "cash"
    assert is_role_phrase("decoration wale") and is_role_phrase("केटरिंगवाल्याला")
    assert not is_role_phrase("Royal Decorators")


def test_inr_formatting_uses_indian_grouping() -> None:
    assert inr(475_000_00) == "₹4,75,000"
    assert inr(12_345_678) == "₹1,23,456.78"
    assert inr(-3_500_00) == "-₹3,500"


# --- offline (rule-based) planner ------------------------------------------------------


def _lex() -> list[LexEntry]:
    def e(kind: str, name: str, keys: list[str], client: str | None = None) -> LexEntry:
        return LexEntry(kind, uuid.uuid4(), name, [phonetic(k).split() for k in keys], client)

    return [
        e("event", "Sharma Wedding", ["sharma"], "Rahul Sharma"),
        e("event", "Patil Wedding", ["patil"], "Sneha Patil"),
        e("client", "Rahul Sharma", ["rahul sharma"]),
        e("client", "Sneha Patil", ["sneha patil"]),
        e("vendor", "Royal Decorators", ["royal decorators"]),
    ]


def _plan(text: str) -> list[tuple[str, dict]]:
    return [(c.name, c.args) for c in OfflineProvider(_lex(), TODAY).plan(text)]


def test_offline_daily_narration_extracts_every_action() -> None:
    calls = _plan(
        "Subah Sharma wedding ke liye decorator ko 25 hazaar diye, catering wale ko 50 hazaar "
        "diye, Patil sir se 2 lakh advance aaya, office ka electricity bill 3500 tha aur Saturday "
        "ke liye ek corporate event confirm hua hai jiska budget 5 lakh hai."
    )
    names = [n for n, _ in calls]
    assert names == ["draft_transaction"] * 4 + ["draft_event"]
    deco, cater, adv, bill, ev = (a for _, a in calls)
    assert (
        deco["kind"] == "expense" and deco["amount"] == 25_000 and deco["event"] == "Sharma Wedding"
    )
    assert cater["category"] == "Catering" and cater["event"] == "Sharma Wedding"  # carried over
    assert adv["kind"] == "payment_in" and adv["as_advance"] and adv["client"] == "Sneha Patil"
    assert bill["category"] == "Office expenses" and "event" not in bill  # overhead, no event
    assert (
        ev["event_type"] == "corporate" and ev["budget"] == 500_000 and ev["date"] == "2026-12-05"
    )


def test_offline_marathi_and_hinglish_sentences() -> None:
    [(n, a)] = _plan("आज पाटील यांच्या लग्नासाठी केटरिंगवाल्याला पन्नास हजार रुपये दिले.")
    assert n == "draft_transaction" and a["amount"] == 50_000 and a["category"] == "Catering"
    assert a["event"] == "Patil Wedding" and a["date"] == TODAY.isoformat()
    calls = _plan("Rahul se 2 lakh advance aaya aur usme se 30 thousand venue wale ko de diye")
    assert [a["kind"] for _, a in calls] == ["payment_in", "expense"]
    assert calls[0][1]["client"] == "Rahul Sharma" and calls[1][1]["category"] == "Venue"


def test_offline_partial_payment_and_questions() -> None:
    [(_, a)] = _plan("Royal decorators ka bill 80 hazaar tha, usme se 30 hazaar cash diye")
    assert a["amount"] == 80_000 and a["paid_now"] == 30_000 and a["payment_method"] == "cash"
    assert _plan("Is mahine kitna profit hua?") == [("get_profit_loss", {"period": "this_month"})]
    assert _plan("कुठल्या ग्राहकाचे पैसे बाकी आहेत?")[0] == ("get_outstanding", {"side": "receivable"})
    assert _plan("How much money do I need to pay vendors next week?")[0] == (
        "get_outstanding",
        {"side": "payable", "due_within_days": 7},
    )
    assert _plan("Open Sharma wedding and show all catering expenses") == [
        ("navigate", {"page": "event", "event": "Sharma Wedding", "category": "Catering"})
    ]
