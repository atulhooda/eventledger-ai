"use client";

import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Key, T } from "@/i18n/dict";
import { formatCompact, formatINR } from "@/lib/format";
import { useSession } from "@/lib/session";

// Categorical palette: brand first, then distinguishable neutrals/hues that work on both themes.
export const PALETTE = ["#3B4BDF", "#2F8F46", "#D08A1E", "#9AA0AE", "#8B5CF6", "#0EA5A4", "#D03A3A", "#6B7280"];

function monthLabel(t: T, m: string) {
  const mo = Number(m.split("-")[1]);
  return mo >= 1 && mo <= 12 ? t(`monthShort.${mo}` as Key) : m;
}

function MoneyTooltip({ active, payload, label }: { active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-line bg-card px-3 py-2 text-[13px] shadow-lg">
      {label && <div className="mb-1 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">{label}</div>}
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="size-2 rounded-sm" style={{ background: p.color }} />
          <span className="text-muted">{p.name}</span>
          <span className="ml-auto font-semibold num">{formatINR(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** Grouped bars of two money series by month. */
export function MonthlyBars({
  data,
  a,
  b,
  height = 260,
}: {
  data: { month: string }[];
  a: { key: string; label: string; color?: string };
  b: { key: string; label: string; color?: string };
  height?: number;
}) {
  const { t } = useSession();
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barGap={4} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis
            dataKey="month"
            tickFormatter={(m: string) => monthLabel(t, m)}
            tick={{ fill: "var(--muted)", fontSize: 12, fontFamily: "var(--font-jetbrains)" }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tickFormatter={(v: number) => formatCompact(v)}
            tick={{ fill: "var(--muted)", fontSize: 12 }}
            axisLine={false}
            tickLine={false}
            width={64}
          />
          <Tooltip content={<MoneyTooltip />} cursor={{ fill: "rgba(0,0,0,0.04)" }} labelFormatter={(l) => monthLabel(t, String(l))} />
          <Bar dataKey={a.key} name={a.label} fill={a.color ?? "#3B4BDF"} radius={[6, 6, 0, 0]} maxBarSize={28} />
          <Bar dataKey={b.key} name={b.label} fill={b.color ?? "#B8BCC8"} radius={[6, 6, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Donut with the total in the middle (Engageo "33% BOOKED" style). */
export function Donut({
  data,
  centerLabel,
  centerValue,
  size = 180,
}: {
  data: { name: string; value: number }[];
  centerLabel: string;
  centerValue: string;
  size?: number;
}) {
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" innerRadius="72%" outerRadius="100%" stroke="none" startAngle={90} endAngle={-270}>
            {data.map((_, i) => (
              <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
            ))}
          </Pie>
          <Tooltip content={<MoneyTooltip />} />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <div className="text-[22px] font-extrabold tracking-tight num">{centerValue}</div>
        <div className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-muted">{centerLabel}</div>
      </div>
    </div>
  );
}

export function Legend({ items }: { items: { label: string; value: string; sub?: string }[] }) {
  return (
    <ul className="space-y-3">
      {items.map((it, i) => (
        <li key={it.label} className="flex items-center gap-3 text-[15px]">
          <span className="size-3 shrink-0 rounded-[3px]" style={{ background: PALETTE[i % PALETTE.length] }} />
          <span className="flex-1 truncate text-ink-2">{it.label}</span>
          <span className="font-semibold num">{it.value}</span>
          {it.sub && <span className="w-12 text-right text-muted num">{it.sub}</span>}
        </li>
      ))}
    </ul>
  );
}
