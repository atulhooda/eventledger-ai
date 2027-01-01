"""Deterministic language helpers for Indian speech: amounts, dates and yes/no replies.

These never call a model. The LLM proposes values; these functions parse what the user
actually said so the backend can verify (or, offline, extract) amounts and dates.
Amounts are returned as integer paise.
"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from datetime import date, timedelta
from fractions import Fraction

DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

# --- number words ---------------------------------------------------------------------

_HI_1_100 = [
    "एक",
    "दो",
    "तीन",
    "चार",
    "पाँच",
    "छह",
    "सात",
    "आठ",
    "नौ",
    "दस",
    "ग्यारह",
    "बारह",
    "तेरह",
    "चौदह",
    "पंद्रह",
    "सोलह",
    "सत्रह",
    "अठारह",
    "उन्नीस",
    "बीस",
    "इक्कीस",
    "बाईस",
    "तेईस",
    "चौबीस",
    "पच्चीस",
    "छब्बीस",
    "सत्ताईस",
    "अट्ठाईस",
    "उनतीस",
    "तीस",
    "इकतीस",
    "बत्तीस",
    "तैंतीस",
    "चौंतीस",
    "पैंतीस",
    "छत्तीस",
    "सैंतीस",
    "अड़तीस",
    "उनतालीस",
    "चालीस",
    "इकतालीस",
    "बयालीस",
    "तैंतालीस",
    "चवालीस",
    "पैंतालीस",
    "छियालीस",
    "सैंतालीस",
    "अड़तालीस",
    "उनचास",
    "पचास",
    "इक्यावन",
    "बावन",
    "तिरपन",
    "चौवन",
    "पचपन",
    "छप्पन",
    "सत्तावन",
    "अट्ठावन",
    "उनसठ",
    "साठ",
    "इकसठ",
    "बासठ",
    "तिरसठ",
    "चौंसठ",
    "पैंसठ",
    "छियासठ",
    "सड़सठ",
    "अड़सठ",
    "उनहत्तर",
    "सत्तर",
    "इकहत्तर",
    "बहत्तर",
    "तिहत्तर",
    "चौहत्तर",
    "पचहत्तर",
    "छिहत्तर",
    "सतहत्तर",
    "अठहत्तर",
    "उन्यासी",
    "अस्सी",
    "इक्यासी",
    "बयासी",
    "तिरासी",
    "चौरासी",
    "पचासी",
    "छियासी",
    "सत्तासी",
    "अट्ठासी",
    "नवासी",
    "नब्बे",
    "इक्यानबे",
    "बानबे",
    "तिरानबे",
    "चौरानबे",
    "पंचानबे",
    "छियानबे",
    "सत्तानबे",
    "अट्ठानबे",
    "निन्यानबे",
]

_MR_1_100 = [
    "एक",
    "दोन",
    "तीन",
    "चार",
    "पाच",
    "सहा",
    "सात",
    "आठ",
    "नऊ",
    "दहा",
    "अकरा",
    "बारा",
    "तेरा",
    "चौदा",
    "पंधरा",
    "सोळा",
    "सतरा",
    "अठरा",
    "एकोणीस",
    "वीस",
    "एकवीस",
    "बावीस",
    "तेवीस",
    "चोवीस",
    "पंचवीस",
    "सव्वीस",
    "सत्तावीस",
    "अठ्ठावीस",
    "एकोणतीस",
    "तीस",
    "एकतीस",
    "बत्तीस",
    "तेहेतीस",
    "चौतीस",
    "पस्तीस",
    "छत्तीस",
    "सदतीस",
    "अडतीस",
    "एकोणचाळीस",
    "चाळीस",
    "एक्केचाळीस",
    "बेचाळीस",
    "त्रेचाळीस",
    "चव्वेचाळीस",
    "पंचेचाळीस",
    "सेहेचाळीस",
    "सत्तेचाळीस",
    "अठ्ठेचाळीस",
    "एकोणपन्नास",
    "पन्नास",
    "एक्कावन्न",
    "बावन्न",
    "त्रेपन्न",
    "चोपन्न",
    "पंचावन्न",
    "छप्पन्न",
    "सत्तावन्न",
    "अठ्ठावन्न",
    "एकोणसाठ",
    "साठ",
    "एकसष्ठ",
    "बासष्ठ",
    "त्रेसष्ठ",
    "चौसष्ठ",
    "पासष्ठ",
    "सहासष्ठ",
    "सदुसष्ठ",
    "अडुसष्ठ",
    "एकोणसत्तर",
    "सत्तर",
    "एकाहत्तर",
    "बाहत्तर",
    "त्र्याहत्तर",
    "चौऱ्याहत्तर",
    "पंच्याहत्तर",
    "शहात्तर",
    "सत्याहत्तर",
    "अठ्ठ्याहत्तर",
    "एकोणऐंशी",
    "ऐंशी",
    "एक्याऐंशी",
    "ब्याऐंशी",
    "त्र्याऐंशी",
    "चौऱ्याऐंशी",
    "पंच्याऐंशी",
    "शहाऐंशी",
    "सत्त्याऐंशी",
    "अठ्ठ्याऐंशी",
    "एकोणनव्वद",
    "नव्वद",
    "एक्याण्णव",
    "ब्याण्णव",
    "त्र्याण्णव",
    "चौऱ्याण्णव",
    "पंच्याण्णव",
    "शहाण्णव",
    "सत्त्याण्णव",
    "अठ्ठ्याण्णव",
    "नव्व्याण्णव",
]

UNITS: dict[str, int] = {}
for _i, _w in enumerate(_HI_1_100, start=1):
    UNITS[_w] = _i
for _i, _w in enumerate(_MR_1_100, start=1):
    UNITS.setdefault(_w, _i)
UNITS.update(
    {
        # common spelling variants (Devanagari)
        "पांच": 5, "छः": 6, "छ": 6, "उन्नीस": 19, "पैंतीस": 35, "पचीस": 25, "सौ": 100,
        "दोन्ही": 2,
        # romanized Hindi / Marathi (Hinglish typing and romanized transcripts)
        "ek": 1, "do": 2, "don": 2, "teen": 3, "tin": 3, "char": 4, "chaar": 4,
        "paanch": 5, "panch": 5, "pach": 5, "chhe": 6, "chhah": 6, "che": 6, "saha": 6,
        "saat": 7, "sat": 7, "aath": 8, "ath": 8, "nau": 9, "nou": 9, "das": 10, "dus": 10,
        "daha": 10, "gyarah": 11, "barah": 12, "baara": 12, "terah": 13, "chaudah": 14,
        "pandrah": 15, "pandhra": 15, "solah": 16, "satrah": 17, "atharah": 18, "unnis": 19,
        "bees": 20, "bis": 20, "vees": 20, "pachees": 25, "pachis": 25, "pachchis": 25,
        "pachchees": 25, "pachvees": 25, "panchvis": 25, "tees": 30, "tis": 30,
        "paintees": 35, "pastis": 35, "chalis": 40, "chalees": 40, "chaalis": 40,
        "paintalis": 45, "pachas": 50, "pachaas": 50, "pannas": 50,
        "saath": 60, "sath": 60, "pachpan": 55, "sattar": 70, "pachattar": 75,
        "pachhattar": 75, "assi": 80, "ainshi": 80, "nabbe": 90, "navvad": 90,
        # English
        "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
        "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12,
        "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17,
        "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
        "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
    }
)  # fmt: skip

# Every romanized Hindi number 11-99 in its common spellings. A number missing here leaves an
# amount unchecked ("tera" and "bara" are everyday words, so they stay out), which is how "adtees hazaar" reached a draft as 78,000.
_ROMAN_HINDI = """
11 gyarah gyara gyaarah igyarah
12 barah baarah
13 terah teraah
14 chaudah chauda chowdah
15 pandrah pandra pandhrah
16 solah sola
17 satrah satra sattrah
18 atharah athara atthara attharah
19 unnis unnees unees
20 bees
21 ikkis ikkees ikis
22 bais baees baais
23 teis teees
24 chaubis chaubees chobis
25 pachees pachis pachchees
26 chhabbis chabbis chhabbees
27 sattais satais sattaees
28 atthais athais atthaees
29 untis unttis untees
31 ikattis ikatis ikattees iktees
32 battis batis battees
33 taintis tetis taintees
34 chauntis chautis chauntees
35 paintis paintees
36 chhattis chattis chhattees
37 saintis saintees
38 adtis adtees artis artees
39 untalis unchalis untalees
41 iktalis iktalees
42 bayalis bayalees byalis
43 taintalis tentalis taintalees
44 chauvalis chavalis chauwalis chauvalees
45 paintalis paintalees
46 chhiyalis chiyalis chhiyalees
47 saintalis saintalees
48 adtalis adtalees artalis
49 unchas unanchas
51 ikyavan ikyawan
52 bavan bawan baavan
53 tirpan tirepan
54 chauvan chauwan
55 pachpan
56 chhappan chappan
57 sattavan satavan sattawan
58 atthavan athavan atthawan
59 unsath
61 iksath
62 basath baasath
63 tirsath tiresath
64 chaunsath chausath
65 painsath
66 chhiyasath chiyasath
67 sadsath sarsath
68 adsath arsath
69 unhattar
71 ikhattar
72 bahattar
73 tihattar
74 chauhattar
75 pachhattar pachattar pichattar pachhatar
76 chhihattar chihattar
77 satattar satahattar
78 athattar athahattar
79 unasi unyasi
81 ikyasi
82 bayasi
83 tirasi
84 chaurasi
85 pachasi pachchasi
86 chhiyasi chiyasi
87 sattasi satasi
88 atthasi athasi
89 navasi nawasi
91 ikyanve ikyanbe
92 banve baanve banbe
93 tiranve tiranbe
94 chauranve chauranbe
95 pachanve pichanve pachanbe
96 chhiyanve chiyanve
97 sattanve sattanbe
98 atthanve athanve
99 ninyanve ninyanbe
"""
for _line in _ROMAN_HINDI.split("\n"):
    if _line:
        _n, *_spellings = _line.split()
        for _w in _spellings:
            UNITS.setdefault(_w, int(_n))

# Words that are numbers only in some contexts and are too risky to read alone.
_AMBIGUOUS_ALONE = {"do", "sat", "che", "tin", "das", "ath", "sath", "ek", "bis", "tis"}

HUNDRED = {"hundred", "sau", "सौ", "शंभर", "shambhar", "shembhar", "शे", "से"}
BIG: dict[str, int] = {
    "thousand": 1000, "k": 1000, "hazaar": 1000, "hazar": 1000, "hajar": 1000,
    "hajaar": 1000, "hazzar": 1000, "हज़ार": 1000, "हजार": 1000,
    "lakh": 100_000, "lakhs": 100_000, "lac": 100_000, "lacs": 100_000, "laakh": 100_000,
    "l": 100_000, "लाख": 100_000, "लाखाचे": 100_000,
    "crore": 10_000_000, "crores": 10_000_000, "cr": 10_000_000, "karod": 10_000_000,
    "karor": 10_000_000, "करोड़": 10_000_000, "करोड": 10_000_000, "कोटी": 10_000_000,
    "koti": 10_000_000, "million": 1_000_000,
}  # fmt: skip

# Fractional words: value multiplies the following big unit ("dhai lakh" = 2.5 lakh).
FRACTIONS: dict[str, Fraction] = {
    "dedh": Fraction(3, 2), "डेढ़": Fraction(3, 2), "डेढ": Fraction(3, 2),
    "deedh": Fraction(3, 2), "didh": Fraction(3, 2), "दीड": Fraction(3, 2),
    "dhai": Fraction(5, 2), "dhaai": Fraction(5, 2), "ढाई": Fraction(5, 2),
    "adich": Fraction(5, 2), "adhich": Fraction(5, 2), "अडीच": Fraction(5, 2),
    "half": Fraction(1, 2), "aadha": Fraction(1, 2), "आधा": Fraction(1, 2),
    "ardha": Fraction(1, 2), "अर्धा": Fraction(1, 2),
}  # fmt: skip
# Modifiers applied to the next number: sava +¼, saadhe +½, paune −¼.
MODIFIERS: dict[str, Fraction] = {
    "sava": Fraction(1, 4), "savva": Fraction(1, 4), "सवा": Fraction(1, 4), "सव्वा": Fraction(1, 4),
    "saadhe": Fraction(1, 2), "sadhe": Fraction(1, 2), "saade": Fraction(1, 2),
    "sade": Fraction(1, 2), "साढ़े": Fraction(1, 2), "साढे": Fraction(1, 2), "साडे": Fraction(1, 2),
    "paune": Fraction(-1, 4), "pone": Fraction(-1, 4), "पौने": Fraction(-1, 4),
    "पावणे": Fraction(-1, 4), "paavne": Fraction(-1, 4),
}  # fmt: skip
CURRENCY = {"rs", "rs.", "inr", "rupees", "rupee", "rupaye", "rupaiye", "rupay", "rupya",
            "रुपये", "रुपए", "रुपया", "रुपयांचे", "रुपयांची", "रु", "रु.", "₹", "/-"}  # fmt: skip

_TOKEN = re.compile(r"₹|[0-9][0-9,]*(?:\.[0-9]+)?|[^\s0-9₹,.!?;:()\"'/-]+")


def _clean(text: str) -> str:
    text = unicodedata.normalize("NFC", text).translate(DEVANAGARI_DIGITS)
    # "25k", "2.5L", "2cr" → "25 k", "2.5 l", "2 cr"
    text = re.sub(r"(?<=\d)(k|K|l|L|cr|Cr|CR|lakh|lac|crore)\b", r" \1", text)
    return text


@dataclass(frozen=True)
class Amount:
    paise: int
    start: int  # token index span in the cleaned token list (for clause splitting)
    end: int
    text: str


def _num_token(tok: str) -> Fraction | None:
    t = tok.replace(",", "")
    if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", t):
        return Fraction(t)
    return None


def _split_marathi_compound(tok: str) -> list[str]:
    """ "साडेतीन" → ["साडे", "तीन"], "सव्वादोन" → ["सव्वा", "दोन"]."""
    for pre in ("साडे", "सव्वा", "पावणे"):
        if tok.startswith(pre) and tok[len(pre) :] in UNITS:
            return [pre, tok[len(pre) :]]
    return [tok]


def tokens(text: str) -> list[str]:
    out: list[str] = []
    for m in _TOKEN.finditer(_clean(text)):
        out.extend(_split_marathi_compound(m.group(0).lower().strip("।.")))
    return [t for t in out if t]


NOT_MONEY_AFTER = {
    "tarikh", "tareekh", "tarik", "तारीख", "तारीखला", "date", "baje", "बजे", "वाजता", "guests",
    "guest", "log", "people", "लोग", "लोक", "pax", "%", "percent", "din", "days", "day", "दिन",
    "दिवस", "saal", "years", "साल", "वर्ष", "km", "kg", "plates", "plate", "थाली",
}  # fmt: skip


def find_amounts(text: str) -> list[Amount]:
    """Every money amount mentioned, in order. "2 lakh 50 hazaar" is one amount.

    Bare small numbers, dates ("20 dec"), times ("5 baje") and counts ("300 guests")
    are not amounts.
    """
    toks = tokens(text)
    found: list[Amount] = []
    ends: set[int] = set()  # where a complete amount stopped
    i = 0
    while i < len(toks):
        start = i
        total = Fraction(0)
        current: Fraction | None = None
        modifier = Fraction(0)
        saw_number = saw_scale = saw_currency = bare = False
        while i < len(toks):
            tok = toks[i]
            nxt = toks[i + 1] if i + 1 < len(toks) else ""
            if tok in CURRENCY:
                saw_currency = True
                i += 1
                if saw_number:
                    break
                continue
            n = _num_token(tok)
            if n is None and tok in UNITS:
                if tok in _AMBIGUOUS_ALONE and not (
                    nxt in BIG or nxt in HUNDRED or nxt in CURRENCY
                ):
                    break
                n = Fraction(UNITS[tok])
            if n is not None:
                if bare:  # "2 3" – two separate numbers
                    break
                if total and nxt in NOT_MONEY_AFTER:  # "dhai lakh, 200 guests"
                    break
                current = (current or Fraction(0)) + n + modifier
                modifier = Fraction(0)
                saw_number = bare = True
                i += 1
                continue
            if tok in MODIFIERS and not bare:
                modifier = MODIFIERS[tok]
                i += 1
                continue
            if tok in FRACTIONS and not bare:
                current = (current or Fraction(0)) + FRACTIONS[tok]
                saw_number = bare = True
                i += 1
                continue
            if tok in HUNDRED and current is not None:
                current *= 100
                saw_scale, bare = True, False
                i += 1
                continue
            if tok in BIG and current is not None:
                total += current * BIG[tok]
                current = None
                saw_scale, bare = True, False
                i += 1
                continue
            break
        value = total + (current or Fraction(0))
        before = toks[start - 1] if start else ""
        # "unnees hazaar paanch sau" with "unnees" unknown would read as 500. A scale word with
        # no number in front means part of the amount was missed, so report no amount at all.
        fragment = before in BIG and len(before) > 1 and start not in ends
        after = toks[i] if i < len(toks) else ""
        plain = not (saw_scale or saw_currency)
        not_money = plain and (
            value < 10 or after in NOT_MONEY_AFTER or after in MONTHS or before in MONTHS
        )
        if saw_number and value > 0 and not not_money and not fragment:
            ends.add(i)
            paise = value * 100
            found.append(
                Amount(
                    paise=math.floor(paise + Fraction(1, 2)),
                    start=start,
                    end=i,
                    text=" ".join(toks[start:i]),
                )
            )
        if i == start:
            i += 1
    return found


def has_unread_amount(text: str) -> bool:
    """A scale word ("… hazaar") whose number was not understood."""
    toks = tokens(text)
    covered = {i for a in find_amounts(text) for i in range(a.start, a.end)}
    return any(t in BIG and len(t) > 1 and i not in covered for i, t in enumerate(toks))


def parse_amount(text: str) -> int | None:
    """The single amount in `text`, in paise; None when there is none."""
    amounts = find_amounts(text)
    return amounts[0].paise if amounts else None


# --- dates ----------------------------------------------------------------------------

WEEKDAYS: dict[str, int] = {}
for _idx, _names in enumerate(
    [
        ("monday", "mon", "somvar", "somwar", "सोमवार"),
        ("tuesday", "tue", "mangalvar", "mangalwar", "मंगलवार", "मंगळवार"),
        ("wednesday", "wed", "budhvar", "budhwar", "बुधवार"),
        ("thursday", "thu", "guruvar", "guruwar", "brihaspativar", "गुरुवार", "गुरूवार"),
        ("friday", "fri", "shukravar", "shukrawar", "शुक्रवार"),
        ("saturday", "sat", "shanivar", "shaniwar", "शनिवार"),
        ("sunday", "sun", "ravivar", "raviwar", "itvar", "रविवार", "इतवार"),
    ]
):
    for _n in _names:
        WEEKDAYS[_n] = _idx

MONTHS = {
    m: i
    for i, names in enumerate(
        [
            ("jan", "january", "जनवरी", "जानेवारी"),
            ("feb", "february", "फरवरी", "फेब्रुवारी"),
            ("mar", "march", "मार्च"),
            ("apr", "april", "अप्रैल", "एप्रिल"),
            ("may", "मई", "मे"),
            ("jun", "june", "जून"),
            ("jul", "july", "जुलाई", "जुलै"),
            ("aug", "august", "अगस्त", "ऑगस्ट"),
            ("sep", "sept", "september", "सितंबर", "सप्टेंबर"),
            ("oct", "october", "अक्टूबर", "ऑक्टोबर"),
            ("nov", "november", "नवंबर", "नोव्हेंबर"),
            ("dec", "december", "दिसंबर", "डिसेंबर"),
        ],
        start=1,
    )
    for m in names
}

TODAY_WORDS = {"today", "aaj", "aj", "आज", "subah", "सुबह", "sham", "शाम", "सकाळी", "संध्याकाळी"}
YESTERDAY_WORDS = {"yesterday", "kal", "काल", "कल"}
TOMORROW_WORDS = {"tomorrow", "उद्या", "udya", "udyaa"}
DAY_BEFORE_WORDS = {"parso", "parson", "परसों", "परवा", "parva"}
LAST_WORDS = {"last", "pichhle", "pichle", "pichhla", "pichla", "पिछले", "पिछला", "मागच्या", "मागील",
              "magchya", "previous"}  # fmt: skip
NEXT_WORDS = {"next", "agle", "agla", "अगले", "अगला", "पुढच्या", "pudhchya", "coming", "aane", "आने"}
FUTURE_HINTS = {"will", "hoga", "hogi", "होगा", "होगी", "karenge", "denge", "करेंगे", "देंगे",
                "aahe", "असेल", "upcoming", "confirm", "booked", "book"}  # fmt: skip


def parse_date(text: str, today: date, prefer: str = "past") -> date | None:
    """Resolve a spoken date. `prefer` breaks ties for "kal" and bare weekdays:
    payments are usually in the past, events in the future."""
    toks = tokens(text)
    s = set(toks)
    m = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", text)
    if m:
        try:
            return date(int(m[1]), int(m[2]), int(m[3]))
        except ValueError:
            return None
    m = re.search(r"\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b", _clean(text))
    if m:
        d, mo = int(m[1]), int(m[2])
        y = int(m[3]) if m[3] else today.year
        y = y + 2000 if y < 100 else y
        try:
            return date(y, mo, d)
        except ValueError:
            pass
    for i, t in enumerate(toks):
        if t in MONTHS:
            for j in (i - 1, i + 1):
                if 0 <= j < len(toks) and toks[j].isdigit() and 1 <= int(toks[j]) <= 31:
                    yr = today.year
                    try:
                        found = date(yr, MONTHS[t], int(toks[j]))
                    except ValueError:
                        return None
                    if prefer == "future" and found < today - timedelta(days=30):
                        found = found.replace(year=yr + 1)
                    if prefer == "past" and found > today + timedelta(days=30):
                        found = found.replace(year=yr - 1)
                    return found
    if s & TOMORROW_WORDS:
        return today + timedelta(days=1)
    if s & DAY_BEFORE_WORDS:
        return today - timedelta(days=2) if prefer == "past" else today + timedelta(days=2)
    if s & YESTERDAY_WORDS:
        if prefer == "future" or s & FUTURE_HINTS:
            return today + timedelta(days=1)
        return today - timedelta(days=1)
    for i, t in enumerate(toks):
        if t in WEEKDAYS:
            wd = WEEKDAYS[t]
            before = toks[i - 1] if i else ""
            if before in LAST_WORDS or (prefer == "past" and before not in NEXT_WORDS):
                delta = (today.weekday() - wd) % 7 or 7
                return today - timedelta(days=delta)
            delta = (wd - today.weekday()) % 7 or 7
            return today + timedelta(days=delta)
    if s & TODAY_WORDS:
        return today
    return None


# --- yes / no -------------------------------------------------------------------------

_YES = {
    "yes", "yeah", "yep", "yup", "ok", "okay", "confirm", "confirmed", "sure", "correct",
    "right", "proceed", "go ahead", "do it", "save", "save it", "save all", "confirm all",
    "yes save", "yes confirm", "done", "all good", "looks good",
    "haan", "han", "haa", "ha", "haanji", "haan ji", "ji haan", "ji", "jee", "theek hai",
    "thik hai", "theek", "thik", "kar do", "kardo", "kar dijiye", "kar dena", "karo",
    "save karo", "save kar do", "record karo", "record kar do", "haan kar do", "bilkul",
    "sab save kar do", "sab kar do", "haan sab", "chalega", "sahi hai", "ho", "hoy", "hoye",
    "ho kara", "nond kara", "kara", "chalel", "barobar",
    "हाँ", "हां", "हा", "जी", "जी हाँ", "हाँ जी", "ठीक है", "कर दो", "कर दीजिए", "करो", "सेव करो",
    "बिल्कुल", "सही है", "चलेगा", "हो", "होय", "हो करा", "नोंद करा", "नोंद करा.", "करा", "चालेल",
    "बरोबर", "ठीक आहे", "सेव्ह करा", "हाँ कर दो", "हां कर दो", "सब सेव कर दो",
}  # fmt: skip
_NO = {
    "no", "nope", "cancel", "cancel it", "dont", "don't", "do not", "stop", "discard",
    "nahi", "nahin", "na", "mat karo", "rehne do", "rahne do", "ruko", "cancel karo",
    "cancel kar do", "nako", "nahi nako", "radd kara", "thamba",
    "नहीं", "नही", "ना", "मत करो", "रहने दो", "रुको", "कैंसल", "कैंसल करो", "नको", "नाही",
    "रद्द करा", "रद्द", "थांबा",
}  # fmt: skip
_FILLERS = {"please", "pls", "bhai", "bhaiya", "sir", "ji", "yaar", "na", "हां", "जी", "अरे",
            "and", "aur", "to", "toh", "please.", "abhi", "now", "sab", "all", "everything",
            "it", "this", "ye", "yeh", "हे", "सगळं", "sagla", "sagle"}  # fmt: skip


def _norm_phrase(text: str) -> str:
    t = unicodedata.normalize("NFC", text).lower()
    t = re.sub(r"[।.,!?;:\"'()\-]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def classify_reply(text: str) -> str | None:
    """'yes' / 'no' only when the *whole* reply is a confirmation or refusal.

    Anything carrying extra information ("haan but 30 hazaar") returns None so it is
    treated as a change, never as authorisation.
    """
    t = _norm_phrase(text)
    if not t or len(t.split()) > 6 or any(ch.isdigit() for ch in t):
        return None
    for vocab, label in ((_NO, "no"), (_YES, "yes")):
        if t in vocab:
            return label
        words = [w for w in t.split() if w not in _FILLERS]
        rest = " ".join(words)
        if rest and rest in vocab:
            return label
        if not rest and label == "yes" and t.split()[0] in ("ji", "जी", "हां"):
            return "yes"
        # every word individually a yes/no word ("haan haan theek hai")
        if words and all(w in vocab for w in words):
            return label
    return None


# --- script / language ----------------------------------------------------------------

_MARATHI_MARKERS = {"आहे", "आणि", "केले", "दिले", "झाले", "पैसे", "करा", "नाही", "होते", "आला", "यांच्या",
                    "साठी", "मध्ये", "ला", "चे", "ची", "च्या", "काय", "किती", "आज", "उद्या", "काल", "ळ"}  # fmt: skip
_HINDI_MARKERS = {"है", "और", "किया", "दिए", "दिया", "हुआ", "पैसे", "करो", "नहीं", "था", "थे", "आया",
                  "के", "की", "का", "में", "क्या", "कितना", "कल", "से"}  # fmt: skip


def detect_language(text: str) -> str:
    """Rough guess: 'mr', 'hi' or 'en' (Latin-script Hinglish counts as 'en' for TTS)."""
    dev = sum(1 for ch in text if "ऀ" <= ch <= "ॿ")
    if dev < max(3, len(text) * 0.2):
        return "en"
    words = set(_norm_phrase(text).split())
    mr = len(words & _MARATHI_MARKERS) + (2 if "ळ" in text else 0)
    hi = len(words & _HINDI_MARKERS)
    return "mr" if mr > hi else "hi"
