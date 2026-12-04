import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
/** Money is integer paise everywhere. These helpers only format/parse for humans. */

const inr0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹12,34,567 (paise hidden when zero) */
export function formatINR(paise: number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (paise == null) return "—";
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.trunc(abs / 100);
  const p = abs % 100;
  const body = p === 0 ? inr0.format(rupees) : inr2.format(rupees + p / 100);
  const prefix = neg ? "−" : opts.sign && paise > 0 ? "+" : "";
  return `${prefix}₹${body}`;
}

/** Compact Indian units: ₹2.8L, ₹1.2Cr, ₹45K */
export function formatCompact(paise: number | null | undefined): string {
  if (paise == null) return "—";
  const neg = paise < 0;
  const r = Math.abs(paise) / 100;
  let s: string;
  if (r >= 1e7) s = `${trim(r / 1e7)}Cr`;
  else if (r >= 1e5) s = `${trim(r / 1e5)}L`;
  else if (r >= 1e3) s = `${trim(r / 1e3)}K`;
  else s = inr0.format(Math.round(r));
  return `${neg ? "−" : ""}₹${s}`;
}

function trim(n: number): string {
  return n >= 100 ? n.toFixed(0) : n.toFixed(n >= 10 ? 1 : 2).replace(/\.?0+$/, "");
}

/**
 * Parse what a person types into integer paise WITHOUT floating point.
 * Accepts "35000", "35,000", "35,000.50", "₹ 3.5 lakh", "2 cr", "45k".
 */
export function parseRupeesToPaise(input: string): number | null {
  let s = input.trim().toLowerCase().replace(/[₹,\s]/g, "").replace(/rs\.?/, "");
  if (!s) return null;
  let mult = 1n;
  const units: [RegExp, bigint][] = [
    [/(crore|cr)$/, 10_000_000n],
    [/(lakhs?|lacs?|l)$/, 100_000n],
    [/(thousand|k)$/, 1_000n],
  ];
  for (const [re, m] of units) {
    if (re.test(s)) {
      s = s.replace(re, "");
      mult = m;
      break;
    }
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  // value = (whole + frac/10^len) * mult rupees -> paise
  const scale = 10n ** BigInt(frac.length);
  const numer = (BigInt(whole) * scale + BigInt(frac || "0")) * mult * 100n;
  if (numer % scale !== 0n) return null; // more precision than paise
  const paise = numer / scale;
  if (paise > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(paise);
}

/** paise -> editable rupee string ("35000" or "35000.50") */
export function paiseToInput(paise: number | null | undefined): string {
  if (!paise) return "";
  const r = Math.trunc(paise / 100);
  const p = paise % 100;
  return p ? `${r}.${String(p).padStart(2, "0")}` : String(r);
}

export function pct(bp: number | null | undefined): string {
  if (bp == null) return "—";
  return `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 1)}%`;
}

const IST = "Asia/Kolkata";

export function todayISO(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(new Date());
}

export function formatDate(iso: string | null | undefined, opts: { year?: boolean } = {}): string {
  if (!iso) return "—";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00+05:30`);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST,
    day: "numeric",
    month: "short",
    ...(opts.year ? { year: "numeric" } : {}),
  }).format(d);
}

export function formatDay(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00+05:30`);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(d);
}

export function daysFromToday(iso: string): number {
  const a = new Date(`${todayISO()}T00:00:00Z`).getTime();
  const b = new Date(`${iso.slice(0, 10)}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

export function relDays(iso: string): string {
  const n = daysFromToday(iso);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

export function titleCase(s: string): string {
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Join class names; later Tailwind utilities override earlier conflicting ones. */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return twMerge(clsx(parts));
}
