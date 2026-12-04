"""Asia/Kolkata calendar helpers and Indian financial years (April-March by default)."""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def today_ist() -> date:
    return datetime.now(IST).date()


def fy_start(d: date, start_month: int = 4) -> date:
    year = d.year if d.month >= start_month else d.year - 1
    return date(year, start_month, 1)


def fy_end(d: date, start_month: int = 4) -> date:
    s = fy_start(d, start_month)
    return date(s.year + 1, s.month, 1) - timedelta(days=1)


def fy_label(d: date, start_month: int = 4) -> str:
    s = fy_start(d, start_month)
    return f"FY {s.year}-{str(s.year + 1)[-2:]}"


def month_start(d: date) -> date:
    return d.replace(day=1)


def add_months(d: date, months: int) -> date:
    m = d.month - 1 + months
    y = d.year + m // 12
    return date(y, m % 12 + 1, 1)


def period_range(period: str, ref: date, start_month: int = 4) -> tuple[date, date]:
    """Resolve a named dashboard period to an inclusive [from, to] range."""
    if period == "today":
        return ref, ref
    if period == "week":
        start = ref - timedelta(days=ref.weekday())
        return start, start + timedelta(days=6)
    if period == "month":
        return month_start(ref), add_months(ref, 1) - timedelta(days=1)
    if period == "fy":
        return fy_start(ref, start_month), fy_end(ref, start_month)
    raise ValueError(f"unknown period {period}")
