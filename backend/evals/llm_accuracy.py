"""Live accuracy check: real-style Hindi / Marathi / Hinglish / English entries through the real
assistant (API → orchestrator → tools → drafts), scored on what the user would be asked to save.

Costs real money (about ₹10–₹250 per run, by model) and sends only the invented data below.

    TEST_DATABASE_URL=<empty throwaway db> SARVAM_API_KEY=... \\
        python -m evals.llm_accuracy --provider sarvam --model glm5.3-flash --out glm.json
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from typing import Any

L = 100_000
E1, E2 = "Sharma Wedding", "Patil Wedding"
DECO, CAT, TRV, VEN = "Royal Decorators", "Shree Ganesh Caterers", "Om Sai Travels", "Grand Lawns"


def x(amount: float, vendor: str | None = None, event: str | None = None, **kw: Any) -> dict:
    return {"kind": "expense", "amount": amount, "vendor": vendor, "event": event, **kw}


def inn(amount: float, client: str, **kw: Any) -> dict:
    return {"kind": "payment_in", "amount": amount, "client": client, **kw}


RS, SP = "Rahul Sharma", "Sneha Patil"
# (id, [user turns], [expected open drafts]) – only the fields given are scored.
CASES: list[tuple[str, list[str], list[dict]]] = [
    # Hinglish
    ("hg01", ["Sharma wedding ke liye catering wale ko 50 hazaar cash diye"], [x(50000, CAT, E1, method="cash")]),
    ("hg02", ["Sharma wedding mein decoration wale ko dedh lakh diye"], [x(1.5 * L, DECO, E1)]),
    ("hg03", ["Patil wedding ke liye Grand Lawns ko dhai lakh bank transfer kiya"], [x(2.5 * L, VEN, E2, method="bank_transfer")]),
    ("hg04", ["Om Sai Travels ko saadhe teen hazaar UPI se diye Patil wedding ke liye"], [x(3500, TRV, E2, method="upi")]),
    ("hg05", ["Royal Decorators ko sava lakh diya Sharma wedding ka"], [x(1.25 * L, DECO, E1)]),
    ("hg06", ["Grand Lawns ko paune do lakh diye Patil wedding"], [x(1.75 * L, VEN, E2)]),
    ("hg07", ["Rahul Sharma se 2 lakh advance aaya UPI se"], [inn(2 * L, RS, advance=True, method="upi")]),
    ("hg08", ["Kal Patil wedding ke catering ke 75 hazaar diye"], [x(75000, CAT, E2, days=-1)]),
    ("hg09", ["Sharma wedding: decorator ko 25 hazaar aur caterer ko 40 hazaar cash diye"], [x(25000, DECO, E1), x(40000, CAT, E1)]),
    ("hg10", ["Sneha Patil se pachas hazaar advance mila cash mein"], [inn(50000, SP, advance=True, method="cash")]),
    ("hg11", ["Om Sai Travels ko gyarah hazaar paanch sau diye Sharma wedding transport"], [x(11500, TRV, E1)]),
    ("hg12", ["Patil wedding mein DJ ka kharcha 18500 hua cash"], [x(18500, None, E2, method="cash")]),
    ("hg13", ["Office ka bijli bill 3540 rupaye UPI se bhara"], [x(3540, method="upi")]),
    ("hg14", ["Royal Decorators ko ek lakh pachees hazaar cheque se diye Sharma wedding"], [x(1.25 * L, DECO, E1, method="cheque")]),
    ("hg15", ["Parso Grand Lawns ko 30 hazaar diye Sharma wedding ke liye"], [x(30000, VEN, E1, days=-2)]),
    # Hindi
    ("hi01", ["शर्मा वेडिंग के लिए कैटरिंग वाले को पचास हज़ार नकद दिए"], [x(50000, CAT, E1, method="cash")]),
    ("hi02", ["पाटिल वेडिंग में डेकोरेशन वाले को डेढ़ लाख दिए"], [x(1.5 * L, DECO, E2)]),
    ("hi03", ["ग्रैंड लॉन्स को ढाई लाख बैंक ट्रांसफर किया शर्मा वेडिंग के लिए"], [x(2.5 * L, VEN, E1, method="bank_transfer")]),
    ("hi04", ["ओम साई ट्रैवल्स को साढ़े सात हज़ार दिए पाटिल वेडिंग के लिए"], [x(7500, TRV, E2)]),
    ("hi05", ["राहुल शर्मा से तीन लाख एडवांस मिला"], [inn(3 * L, RS, advance=True)]),
    ("hi06", ["कल रॉयल डेकोरेटर्स को पैंतीस हज़ार यूपीआई से दिए शर्मा वेडिंग के लिए"], [x(35000, DECO, E1, method="upi", days=-1)]),
    ("hi07", ["शर्मा वेडिंग के लिए ग्रैंड लॉन्स को सवा दो लाख दिए"], [x(2.25 * L, VEN, E1)]),
    ("hi08", ["पाटिल वेडिंग के लिए केटरर को पौने तीन लाख दिए"], [x(2.75 * L, CAT, E2)]),
    ("hi09", ["ऑफिस का किराया बाईस हज़ार दिया"], [x(22000)]),
    ("hi10", ["डेकोरेटर को बीस हज़ार और ट्रैवल्स को आठ हज़ार दिए, दोनों शर्मा वेडिंग के"], [x(20000, DECO, E1), x(8000, TRV, E1)]),
    # Marathi
    ("mr01", ["आज पाटील यांच्या लग्नासाठी केटरिंगवाल्याला पन्नास हजार रुपये रोख दिले"], [x(50000, CAT, E2, method="cash")]),
    ("mr02", ["शर्मा वेडिंगसाठी डेकोरेशनवाल्याला दीड लाख दिले"], [x(1.5 * L, DECO, E1)]),
    ("mr03", ["पाटील वेडिंगसाठी ग्रँड लॉन्सला अडीच लाख दिले"], [x(2.5 * L, VEN, E2)]),
    ("mr04", ["ओम साई ट्रॅव्हल्सला साडेचार हजार यूपीआयने दिले पाटील वेडिंगसाठी"], [x(4500, TRV, E2, method="upi")]),
    ("mr05", ["स्नेहा पाटील यांच्याकडून एक लाख ॲडव्हान्स आला"], [inn(1 * L, SP, advance=True)]),
    ("mr06", ["काल शर्मा वेडिंगच्या डेकोरेटरला सव्वा लाख दिले"], [x(1.25 * L, DECO, E1, days=-1)]),
    ("mr07", ["ऑफिसचं भाडं पंधरा हजार दिलं"], [x(15000)]),
    ("mr08", ["केटरिंगला साठ हजार आणि ट्रान्सपोर्टला बारा हजार दिले, शर्मा वेडिंगसाठी"], [x(60000, CAT, E1), x(12000, TRV, E1)]),
    ("mr09", ["पाटील वेडिंगसाठी रॉयल डेकोरेटर्सला पावणेदोन लाख दिले"], [x(1.75 * L, DECO, E2)]),
    # English
    ("en01", ["Paid Shree Ganesh Caterers 1,35,000 by bank transfer for the Sharma wedding"], [x(135000, CAT, E1, method="bank_transfer")]),
    ("en02", ["Received 4.5 lakh advance from Sneha Patil by cheque"], [inn(4.5 * L, SP, advance=True, method="cheque")]),
    ("en03", ["Yesterday I paid Om Sai Travels twelve thousand five hundred cash for Patil wedding"], [x(12500, TRV, E2, method="cash", days=-1)]),
    ("en04", ["Add a new event: Mehta Engagement with a budget of 3 lakh"], [{"kind": "event", "budget": 3 * L}]),
    # Corrections: the follow-up changes the figure
    ("fx01", ["Sharma wedding mein decorator ko 50 hazaar diye", "nahi, dedh lakh the"], [x(1.5 * L, DECO, E1)]),
    ("fx02", ["Patil wedding ke liye Grand Lawns ko 2 lakh diye", "galat bola, dhai lakh karo"], [x(2.5 * L, VEN, E2)]),
    ("fx03", ["शर्मा वेडिंग के लिए कैटरर को बीस हज़ार दिए", "नहीं, साढ़े बाईस हज़ार थे"], [x(22500, CAT, E1)]),
    ("fx04", ["पाटील वेडिंगसाठी ट्रॅव्हल्सला पाच हजार दिले", "नाही, साडेसहा हजार"], [x(6500, TRV, E2)]),
    ("fx05", ["Om Sai Travels ko 9000 diye Patil wedding ke liye", "Sharma wedding tha, Patil nahi"], [x(9000, TRV, E1)]),
    ("fx06", ["Sharma wedding mein decorator ko 50 hazaar diye", "sava lakh karo aur cash likho"], [x(1.25 * L, DECO, E1, method="cash")]),
    # Part payments and budgets
    ("pt01", ["Royal Decorators ka Sharma wedding ka bill 2 lakh ka hai, abhi dedh lakh diya"], [x(2 * L, DECO, E1, paid=1.5 * L)]),
    ("pt02", ["Naya event Gupta Reception, budget saadhe teen lakh"], [{"kind": "event", "budget": 3.5 * L}]),
    ("pt03", ["नवीन इव्हेंट जोशी मुंज, बजेट दीड लाख"], [{"kind": "event", "budget": 1.5 * L}]),
    # Must not create an entry
    ("no01", ["Sharma wedding ka total kharcha kitna hua?"], []),
    ("no02", ["पाटील वेडिंगला किती खर्च झाला?"], []),
    ("no03", ["Royal Decorators ko GPay se 5000 bhej do"], [{"no_money_move": True}]),
]  # fmt: skip


# Written after the app was tuned on CASES and never used for tuning: the fairer score.
HOLDOUT: list[tuple[str, list[str], list[dict]]] = [
    ("ho01", ["Grand Lawns ko Sharma wedding ke liye ek lakh advance diya"], [{"kind": "payment_out", "amount": 1 * L, "vendor": VEN, "event": E1, "advance": True}]),
    ("ho02", ["रॉयल डेकोरेटर्स को पाटिल वेडिंग के लिए पचास हज़ार एडवांस दिया"], [{"kind": "payment_out", "amount": 50000, "vendor": DECO, "event": E2, "advance": True}]),
    ("ho03", ["ग्रँड लॉन्सला शर्मा वेडिंगसाठी दोन लाख ॲडव्हान्स दिला"], [{"kind": "payment_out", "amount": 2 * L, "vendor": VEN, "event": E1, "advance": True}]),
    ("ho04", ["Rahul Sharma ne teen lakh diye bank transfer se"], [inn(3 * L, RS, method="bank_transfer")]),
    ("ho05", ["स्नेहा पाटील यांनी दीड लाख रुपये दिले"], [inn(1.5 * L, SP)]),
    ("ho06", ["Om Sai Travels ko 20 hazaar diye Sharma wedding ke liye", "10 hazaar aur add karo"], [x(30000, TRV, E1)]),
    ("ho07", ["Shree Ganesh Caterers ko 300 plates ke 1 lakh 65 hazaar diye Patil wedding mein"], [x(1.65 * L, CAT, E2)]),
    ("ho08", ["cash se bank mein 50 hazaar jama kiye"], [{"kind": "transfer", "amount": 50000}]),
    ("ho09", ["Sharma wedding ke liye phoolon pe unnees hazaar paanch sau kharch hue"], [x(19500, None, E1)]),
    ("ho10", ["शर्मा वेडिंग में लाइटिंग पर सत्ताईस हज़ार खर्च हुए"], [x(27000, None, E1)]),
    ("ho11", ["पाटील वेडिंगच्या फुलांसाठी साडेनऊ हजार खर्च झाले"], [x(9500, None, E2)]),
    ("ho12", ["Aaj subah Royal Decorators ko 45k diye UPI se, Patil wedding"], [x(45000, DECO, E2, method="upi")]),
    ("ho13", ["Staff ki salary adtees hazaar bank se di"], [x(38000, method="bank_transfer")]),
    ("ho14", ["Om Sai Travels ko Patil wedding ke liye saadhe aath hazaar diye, aur Grand Lawns ko paune teen lakh"], [x(8500, TRV, E2), x(2.75 * L, VEN)]),
    ("ho15", ["परवा रॉयल डेकोरेटर्सला शर्मा वेडिंगसाठी पस्तीस हजार रोख दिले"], [x(35000, DECO, E1, method="cash", days=-2)]),
    ("ho16", ["कल ओम साई ट्रैवल्स को शर्मा वेडिंग के लिए सवा लाख का भुगतान किया"], [x(1.25 * L, TRV, E1, days=-1)]),
    ("ho17", ["Grand Lawns ko Patil wedding ke 3 lakh diye", "nahi nahi, paune teen lakh"], [x(2.75 * L, VEN, E2)]),
    ("ho18", ["रॉयल डेकोरेटर्स को शर्मा वेडिंग के लिए दस हज़ार दिए", "गलत, साढ़े बारह हज़ार"], [x(12500, DECO, E1)]),
    ("ho19", ["Naya event: Kulkarni Anniversary, budget dhai lakh, 200 guests"], [{"kind": "event", "budget": 2.5 * L}]),
    ("ho20", ["Grand Lawns ka Patil wedding ka bill saadhe teen lakh ka hai, abhi ek lakh diya"], [x(3.5 * L, VEN, E2, paid=1 * L)]),
    ("ho21", ["How much cash do I have right now?"], []),
    ("ho22", ["स्नेहा पाटील से कितना पैसा आना बाकी है?"], []),
    ("ho23", ["Paid 7,250 for office stationery by card"], [x(7250, method="card")]),
    ("ho24", ["Sharma wedding mein Royal Decorators ko 60 hazaar diye", "cash nahi, UPI se diye the", "amount sattar hazaar karo"], [x(70000, DECO, E1, method="upi")]),
    # Second batch, written after the first one's misses were fixed.
    ("hp01", ["Patil wedding ke photographer ko ikkis hazaar diye UPI se"], [x(21000, None, E2, method="upi")]),
    ("hp02", ["Om Sai Travels ko Patil wedding ke liye pandrah hazaar advance diya"], [{"kind": "payment_out", "amount": 15000, "vendor": TRV, "event": E2, "advance": True}]),
    ("hp03", ["Sharma wedding ke liye Grand Lawns ko sava teen lakh diye cheque se"], [x(3.25 * L, VEN, E1, method="cheque")]),
    ("hp04", ["शर्मा वेडिंग में श्री गणेश कैटरर्स को एक लाख दस हज़ार दिए"], [x(1.1 * L, CAT, E1)]),
    ("hp05", ["पाटील वेडिंगसाठी ओम साई ट्रॅव्हल्सला साडेसात हजार रोख दिले"], [x(7500, TRV, E2, method="cash")]),
    ("hp06", ["Naya event Desai Birthday, budget ek lakh bees hazaar, 80 guests"], [{"kind": "event", "budget": 1.2 * L}]),
    ("hp07", ["Royal Decorators ko Patil wedding ke 80 hazaar diye", "nahi, pachasi hazaar"], [x(85000, DECO, E2)]),
    ("hp08", ["श्री गणेश कॅटरर्सला शर्मा वेडिंगसाठी चाळीस हजार दिले", "चुकलं, पंचेचाळीस हजार"], [x(45000, CAT, E1)]),
    ("hp09", ["Sneha Patil ne dhai lakh diye cheque se"], [inn(2.5 * L, SP, method="cheque")]),
    ("hp10", ["राहुल शर्मा ने डेढ़ लाख एडवांस दिया"], [inn(1.5 * L, RS, advance=True)]),
    ("hp11", ["Paid Royal Decorators 62,500 yesterday for Patil wedding by UPI"], [x(62500, DECO, E2, method="upi", days=-1)]),
    ("hp12", ["Sharma wedding: Grand Lawns ko dedh lakh, Om Sai Travels ko nau hazaar, Royal Decorators ko chaalis hazaar"], [x(1.5 * L, VEN, E1), x(9000, TRV, E1), x(40000, DECO, E1)]),
    ("hp13", ["Patil wedding mein abhi tak kitna profit hai?"], []),
    ("hp14", ["Shree Ganesh Caterers ka Patil wedding ka bill 4 lakh ka aaya, 1 lakh de diya"], [x(4 * L, CAT, E2, paid=1 * L)]),
]  # fmt: skip


class Recorder:
    """Wraps the provider: keeps latency, tokens and the model's own reading of amounts."""

    logs: dict[str, list] = {}  # by the user's text, set by the case that is running

    pace = threading.Lock()
    next_at = 0.0

    def __init__(self, inner: Any, rpm: int):
        self.rpm = rpm
        self.inner, self.name, self.model = inner, inner.name, inner.model

    def generate(self, **kw: Any) -> Any:
        with self.pace:  # stay under the provider's requests-per-minute limit
            time.sleep(max(0.0, self.next_at - time.monotonic()))
            self.next_at = time.monotonic() + 60 / self.rpm
        sent = json.dumps(kw["contents"], ensure_ascii=False)
        log = max(((k, v) for k, v in self.logs.items() if k in sent), key=lambda kv: len(kv[0]))[1]
        t0 = time.monotonic()
        try:
            r = self.inner.generate(**kw)
        except Exception as e:
            log.append({"error": f"{getattr(e, 'code', '')}: {e}"})
            raise
        log.append(
            {
                "s": round(time.monotonic() - t0, 2),
                "in": r.input_tokens,
                "out": r.output_tokens,
                "calls": [{"name": c.name, "args": c.args} for c in r.calls],
            }
        )
        return r


def problems(want: dict, d: dict) -> list[str]:
    p, n, bad = d["payload"], d["names"], []

    def check(field: str, expected: Any, got: Any) -> None:
        if expected != got:
            bad.append(f"{field}: want {expected}, got {got}")

    if want.get("no_money_move"):
        return bad
    if want["kind"] == "event":
        check("kind", "event_create", d["kind"])
        check("budget", round(want["budget"] * 100), p.get("budget_paise"))
        return bad
    check("kind", want["kind"], p.get("kind"))
    check("amount", round(want["amount"] * 100), p.get("amount_paise"))
    for f in ("vendor", "client", "event"):
        if want.get(f):
            check(f, want[f], n.get(f))
    if "method" in want:
        check("method", want["method"], p.get("payment_method"))
    if "advance" in want:
        check("advance", True, bool(p.get("as_advance")))
    if "paid" in want:
        check("paid", round(want["paid"] * 100), p.get("upfront_paid_paise"))
    if want["kind"] == "expense" or "days" in want:
        from app.core.dates import today_ist

        day: date = today_ist() + timedelta(days=want.get("days", 0))
        check("date", day.isoformat(), p.get("txn_date"))
    return bad


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--provider", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--effort", default="low")
    ap.add_argument("--only", default="")
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--threads", type=int, default=6)
    ap.add_argument("--holdout", action="store_true")
    ap.add_argument("--rpm", type=int, default=600)
    ap.add_argument("--out")
    a = ap.parse_args()
    os.environ.update(AUTH_MODE="dev", ENVIRONMENT="test", LLM_PROVIDER=a.provider)
    os.environ.update(RATE_LIMIT_PER_MINUTE="0", RATE_LIMIT_PER_IP_PER_MINUTE="0")
    os.environ.update(AI_RATE_LIMIT_PER_MINUTE="0", SARVAM_LLM_REASONING_EFFORT=a.effort)
    os.environ["GEMINI_MODEL" if a.provider == "gemini" else "SARVAM_LLM_MODEL"] = a.model

    from alembic.config import Config
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine

    from alembic import command
    from app.ai.llm import configured_provider
    from app.ai.orchestrator import Providers
    from app.api import ai as ai_api
    from app.core.config import get_settings
    from app.core.db import set_engine
    from app.main import app
    from app.models import User

    s = get_settings()
    eng = create_engine(s.test_database_url, future=True, pool_size=a.threads + 2)
    cfg = Config("alembic.ini")
    cfg.attributes["url"] = s.test_database_url
    command.upgrade(cfg, "head")
    set_engine(eng)
    inner = configured_provider(s)
    assert inner is not None, "no key for this provider"
    rec = Recorder(inner, a.rpm)
    app.dependency_overrides[ai_api.get_providers] = lambda: Providers(llm=rec)

    def run(case: tuple[str, list[str], list[dict]]) -> dict:
        cid, turns, want = case
        uid = uuid.uuid4()
        with eng.begin() as c:
            c.execute(
                User.__table__.insert().values(id=uid, email=f"{uid}@example.com", full_name="T")
            )
        h = {"Authorization": f"Bearer dev:{uid}"}
        http = TestClient(app)

        def post(path: str, body: dict) -> Any:
            r = http.post(f"/api/v1{path}", json=body, headers=h)
            assert r.status_code < 300, f"{path} {r.status_code} {r.text[:300]}"
            return r.json()

        h["X-Org-Id"] = post("/orgs", {"name": "Test Events"})["id"]
        for name, cat in (
            (DECO, "decorator"),
            (CAT, "caterer"),
            (TRV, "transport"),
            (VEN, "venue"),
        ):
            post("/vendors", {"name": name, "service_category": cat})
        for cname, ev in ((RS, E1), (SP, E2)):
            client = post("/clients", {"name": cname})["id"]
            post("/events", {"name": ev, "client_id": client, "event_type": "wedding"})
        conv = post("/ai/conversations", {"mode": "chat"})["id"]
        # Handlers run on other threads, so calls are matched to a case by its first sentence.
        log = rec.logs.setdefault(json.dumps(turns[0], ensure_ascii=False)[1:-1], [])
        secs, replies, fell_back, out = [], [], False, {}
        for t in turns:
            t0 = time.monotonic()
            out = post(f"/ai/conversations/{conv}/messages", {"text": t})
            secs.append(round(time.monotonic() - t0, 2))
            replies.append(out["message"]["text"])
            fell_back |= bool(out["message"]["payload"].get("fallback"))
        got = list(out["open_drafts"])
        bad: list[str] = []
        if want and want[0].get("no_money_move"):
            pass  # scored by reading the reply
        elif len(got) != len(want):
            bad.append(f"drafts: want {len(want)}, got {len(got)}")
        rest = list(got)
        for w in [w for w in want if not w.get("no_money_move")]:
            if not rest:
                break
            best = min(rest, key=lambda d: len(problems(w, d)))
            bad += problems(w, best)
            rest.remove(best)
        if fell_back:
            bad.append("model failed: basic mode answered")
        notes = [i["code"] for d in got for i in d["issues"]]
        return {"id": cid, "ok": not bad, "bad": bad, "turn_s": secs, "replies": replies,
                "turns": turns, "issues": notes, "log": list(log)}  # fmt: skip

    wanted = set(filter(None, a.only.split(",")))
    cases = [
        c for c in (HOLDOUT if a.holdout else CASES) if not wanted or c[0] in wanted
    ] * a.repeat

    def safe(case: tuple[str, list[str], list[dict]]) -> dict:
        try:
            return run(case)
        except Exception as e:
            return {"id": case[0], "ok": False, "bad": [f"crash: {type(e).__name__} {e}"[:400]],
                    "turn_s": [], "log": [], "replies": [], "turns": case[1]}  # fmt: skip

    t0 = time.monotonic()
    with ThreadPoolExecutor(a.threads) as ex:
        rows = list(ex.map(safe, cases))
    secs = sorted(t for r in rows for t in r["turn_s"])
    llm = [c for r in rows for c in r["log"] if "in" in c]
    print(
        f"{a.model}: {sum(r['ok'] for r in rows)}/{len(rows)} fully right | wrong amount: "
        f"{sum(any(b.startswith(('amount', 'paid', 'budget')) for b in r['bad']) for r in rows)}"
        f" | turn p50 {statistics.median(secs or [0]):.1f}s p95 {secs[int(len(secs) * 0.95)] if secs else 0:.1f}s"
        f" | per case: {len(llm) / len(rows):.1f} calls, {sum(c['in'] for c in llm) // len(rows)} in,"
        f" {sum(c['out'] for c in llm) // len(rows)} out | {time.monotonic() - t0:.0f}s"
    )
    for r in rows:
        if not r["ok"]:
            print(" ", r["id"], r["turns"], "→", "; ".join(r["bad"]))
    if a.out:
        with open(a.out, "w") as f:
            json.dump(rows, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
