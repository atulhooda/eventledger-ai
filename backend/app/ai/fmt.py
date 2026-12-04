"""Deterministic display formatting shared by tools, previews and spoken summaries."""

from datetime import date


def inr(paise: int) -> str:
    """₹ with Indian digit grouping: 12345678 paise → "₹1,23,456.78"; whole rupees drop .00."""
    neg = paise < 0
    rupees, p = divmod(abs(paise), 100)
    s = str(rupees)
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        groups: list[str] = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        s = ",".join(groups) + "," + tail
    out = f"₹{s}" + (f".{p:02d}" if p else "")
    return f"-{out}" if neg else out


def day(d: date | None) -> str:
    return d.strftime("%-d %b %Y") if d else "—"
