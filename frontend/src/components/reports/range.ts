import { fmt, type T } from "@/i18n/dict";
import { todayISO } from "@/lib/format";

export type RangeKey = "month" | "last_month" | "fy" | "last_fy" | "custom";

function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function lastDay(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Resolve a named range to inclusive ISO dates (Asia/Kolkata calendar, Indian FY). */
export function resolveRange(key: RangeKey, fyStartMonth: number, custom: { from: string; to: string }): {
  from: string;
  to: string;
} {
  const [y, m] = todayISO().split("-").map(Number);
  if (key === "month") return { from: iso(y, m, 1), to: iso(y, m, lastDay(y, m)) };
  if (key === "last_month") {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return { from: iso(py, pm, 1), to: iso(py, pm, lastDay(py, pm)) };
  }
  if (key === "fy" || key === "last_fy") {
    let start = m >= fyStartMonth ? y : y - 1;
    if (key === "last_fy") start -= 1;
    const endMonth = fyStartMonth === 1 ? 12 : fyStartMonth - 1;
    const endYear = fyStartMonth === 1 ? start : start + 1;
    return { from: iso(start, fyStartMonth, 1), to: iso(endYear, endMonth, lastDay(endYear, endMonth)) };
  }
  return custom;
}

/** "FY 2025-26". Pass `t` (from useSession) to get it in the current language. */
export function fyLabel(from: string, t?: T): string {
  const y = Number(from.slice(0, 4));
  const span = `${y}-${String(y + 1).slice(-2)}`;
  return t ? fmt(t("range.fy"), { y: span }) : `FY ${span}`;
}
