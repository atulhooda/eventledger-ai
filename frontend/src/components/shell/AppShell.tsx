"use client";

import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  CalendarDays,
  ClipboardList,
  ChevronsLeft,
  ChevronsRight,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  PartyPopper,
  Plus,
  ReceiptIndianRupee,
  Sparkles,
  Settings,
  Store,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "@/lib/api";
import { cn, formatINR } from "@/lib/format";
import { clientHref, eventHref, vendorHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { LANG_LABELS, fmt, relDaysT, type Key } from "@/i18n/dict";
import type { Lang } from "@/lib/types";
import { useEntry } from "@/components/forms/EntryProvider";
import { useAiT } from "@/i18n/ai";
import { useAssistant } from "@/components/assistant/AssistantProvider";
import { Logo, LogoMark } from "./Logo";

const NAV: { href: string; key: Key; icon: typeof LayoutDashboard }[] = [
  { href: "/", key: "nav.dashboard", icon: LayoutDashboard },
  { href: "/transactions", key: "nav.transactions", icon: ReceiptIndianRupee },
  { href: "/events", key: "nav.events", icon: PartyPopper },
  { href: "/clients", key: "nav.clients", icon: Users },
  { href: "/vendors", key: "nav.vendors", icon: Store },
  { href: "/quotations", key: "nav.quotations", icon: FileText },
  { href: "/work-orders", key: "nav.workOrders", icon: ClipboardList },
  { href: "/calendar", key: "nav.calendar", icon: CalendarDays },
  { href: "/reports", key: "nav.reports", icon: TrendingUp },
  { href: "/settings", key: "nav.settings", icon: Settings },
];

function Sidebar({ collapsed, peek = false, onToggle, onNavigate }: { collapsed: boolean; peek?: boolean; onToggle?: () => void; onNavigate?: () => void }) {
  const path = usePathname();
  const { t, org, role, prefs, setPrefs, logout, me } = useSession();
  const aiT = useAiT();
  const router = useRouter();
  const aiActive = path.startsWith("/assistant");
  return (
    <aside
      className={cn(
        "flex h-full flex-col bg-sidebar text-sidebar-ink transition-[width] duration-200",
        peek && "shadow-[8px_0_32px_-8px_rgba(0,0,0,0.45)]",
        collapsed ? "w-[76px]" : "w-[236px]",
      )}
    >
      <div className="flex h-[60px] items-center justify-between border-b border-sidebar-line px-[18px]">
        {collapsed ? (
          onToggle ? (
            <button onClick={onToggle} title={t("shell.expand")} aria-label={t("shell.expand")} className="group relative mx-auto rounded-xl">
              <LogoMark />
              <span className="absolute -right-2 -bottom-1 flex size-5 items-center justify-center rounded-full bg-white text-black shadow ring-2 ring-sidebar transition group-hover:scale-110">
                <ChevronsRight className="size-3" />
              </span>
            </button>
          ) : (
            <LogoMark />
          )
        ) : (
          <>
            <Logo />
            {onToggle && !peek && (
              <button onClick={onToggle} title={t("shell.collapseAria")} aria-label={t("shell.collapseAria")} className="flex size-8 items-center justify-center rounded-lg text-[#9a9a9a] hover:bg-white/10 hover:text-white">
                <ChevronsLeft className="size-4" />
              </button>
            )}
          </>
        )}
      </div>
      <nav className="flex-1 overflow-y-auto px-2.5 pt-7">
        {!collapsed && <div className="mb-3 px-3 font-mono text-[11.5px] uppercase tracking-[0.24em] text-[#8a8a8a]">{t("nav.workspace")}</div>}
        <ul className="space-y-1.5">
          {NAV.map(({ href, key, icon: Icon }) => {
            const active = href === "/" ? path === "/" : path.startsWith(href);
            return (
              <li key={href}>
                <Link
                  href={href}
                  onClick={onNavigate}
                  title={collapsed ? t(key) : undefined}
                  className={cn(
                    "flex h-10 items-center gap-3 rounded-[10px] px-3 text-[15px] font-medium transition-colors",
                    active
                      ? "bg-brand text-white shadow-[0_0_22px_-2px_rgba(59,75,223,0.65)]"
                      : "text-sidebar-ink hover:bg-white/[0.06] hover:text-white",
                    collapsed && "justify-center px-0",
                  )}
                >
                  <Icon className="size-[18px] shrink-0" strokeWidth={1.75} />
                  {!collapsed && t(key)}
                </Link>
              </li>
            );
          })}
        </ul>
        <div className={cn("mt-5 border-t border-sidebar-line pt-5", collapsed && "mt-4 pt-4")}>
          <Link
            href="/assistant"
            onClick={onNavigate}
            title={collapsed ? aiT("ai.nav") : undefined}
            className={cn(
              "flex h-10 items-center gap-3 rounded-[10px] px-3 text-[15px] font-medium transition-colors",
              aiActive
                ? "bg-brand text-white shadow-[0_0_22px_-2px_rgba(59,75,223,0.65)]"
                : "text-sidebar-ink hover:bg-white/[0.06] hover:text-white",
              collapsed && "justify-center px-0",
            )}
          >
            <Sparkles className="size-[18px] shrink-0" strokeWidth={1.75} />
            {!collapsed && aiT("ai.nav")}
          </Link>
        </div>
      </nav>
      {onToggle && (
        <button
          onClick={onToggle}
          className="mx-2.5 mb-3 flex h-10 items-center justify-center gap-2 rounded-lg border border-sidebar-line text-[13px] text-[#c8c8c8] hover:bg-white/10 hover:text-white"
          aria-label={collapsed || peek ? t("shell.expand") : t("shell.collapseAria")}
        >
          {collapsed ? (
            <ChevronsRight className="size-4" />
          ) : peek ? (
            <><ChevronsRight className="size-4" /> {t("shell.expand")}</>
          ) : (
            <><ChevronsLeft className="size-4" /> {t("shell.collapse")}</>
          )}
        </button>
      )}
      {!collapsed && (
        <div className="space-y-3 border-t border-sidebar-line px-[18px] pb-4 pt-4">
          <div>
            <div className="truncate text-[15px] font-semibold text-white">{org?.name ?? "—"}</div>
            <div className="truncate text-[13px] text-[#9a9a9a]">{org?.legal_name || org?.city || me?.email}</div>
          </div>
          <div className="flex overflow-hidden rounded-[10px] border border-[#3a3a3a] text-[13.5px]">
            {(Object.keys(LANG_LABELS) as Lang[]).map((l) => (
              <button
                key={l}
                onClick={() => setPrefs({ lang: l })}
                className={cn("flex-1 py-1.5 transition-colors", prefs.lang === l ? "bg-brand text-white" : "text-sidebar-ink hover:bg-white/5")}
              >
                {LANG_LABELS[l]}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <button
              onClick={() => router.push("/settings")}
              className="rounded-[10px] border border-[#2e2e2e] px-3 py-1.5 text-[13px] text-sidebar-ink hover:border-[#444]"
              title={me?.email}
            >
              {t("nav.iam")} <span className="font-semibold capitalize text-white">{role ? t(`role.${role}`) : "—"}</span>
            </button>
            <button onClick={() => void logout()} className="flex items-center gap-2 text-[13.5px] text-sidebar-ink hover:text-white">
              <LogOut className="size-4" /> {t("nav.logout")}
            </button>
          </div>
          <div className="flex items-center gap-2 pt-1 font-mono text-[11px] uppercase tracking-[0.24em] text-[#8a8a8a]">
            <span className="size-1.5 rounded-full bg-brand" /> {t("nav.poweredBy")}
          </div>
        </div>
      )}
    </aside>
  );
}

function subscribeTick(cb: () => void) {
  const id = setInterval(cb, 15_000);
  return () => clearInterval(id);
}
const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;

function Clock() {
  const ts = useSyncExternalStore(subscribeTick, minuteNow, () => null);
  const now = ts == null ? null : new Date(ts);
  if (!now) return <span className="font-mono text-[12.5px] tracking-[0.22em]">&nbsp;</span>;
  const s = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(now)
    .replace(/,(?=[^,]*$)/, "")
    .toUpperCase();
  return (
    <span className="flex items-center gap-2.5 font-mono text-[12.5px] tracking-[0.22em] text-ink-2">
      <span className="size-1.5 rounded-full bg-pos" />
      {s}
    </span>
  );
}

function useOutside(ref: React.RefObject<HTMLElement | null>, onOut: () => void) {
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [ref, onOut]);
}

function Alerts() {
  const { orgId, t } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, () => setOpen(false));
  const q = useQuery({ queryKey: ["dashboard", orgId, "alerts"], queryFn: () => api.dashboard({ period: "month" }), enabled: !!orgId });
  const items = [
    ...(q.data?.budget_alerts ?? []).map((a) => ({
      key: `b${a.event_id}`,
      href: eventHref(a.event_id),
      tone: a.level === "over" ? "neg" : "warn",
      title: fmt(t(a.level === "over" ? "shell.overBudget" : "shell.nearBudget"), { name: a.event_name }),
      sub: fmt(t("shell.spentOf"), { spent: formatINR(a.spent_paise), budget: formatINR(a.budget_paise) }),
    })),
    ...(q.data?.deadlines ?? []).map((d) => ({
      key: `d${d.txn_id}`,
      // A bill with no client/vendor has no party page: open the bill itself.
      href: !d.party_id
        ? `/transactions?open=${d.txn_id}`
        : d.side === "receive"
          ? clientHref(d.party_id)
          : vendorHref(d.party_id),
      tone: d.days_overdue > 0 ? "neg" : "brand",
      title: fmt(t(d.side === "receive" ? "shell.collect" : "shell.pay"), { amt: formatINR(d.outstanding_paise), name: d.party_name ?? "—" }),
      sub: d.days_overdue > 0 ? fmt(t("rep.daysOverdue"), { n: d.days_overdue }) : fmt(t("dash.dueWhen"), { when: relDaysT(t, d.due) }),
    })),
  ];
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="relative rounded-xl p-2.5 text-ink-2 hover:bg-black/5" aria-label={t("shell.alerts")}>
        <Bell className="size-[20px]" strokeWidth={1.75} />
        {items.length > 0 && <span className="absolute right-2 top-2 size-2 rounded-full bg-neg" />}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="absolute right-0 top-12 z-40 w-[360px] max-w-[90vw] overflow-hidden rounded-2xl border border-line bg-card shadow-xl"
          >
            <div className="border-b border-line px-4 py-3 font-mono text-[11.5px] uppercase tracking-[0.22em] text-muted">{t("shell.needsYou")}</div>
            {items.length === 0 ? (
              <div className="px-4 py-6 text-[14.5px] text-muted">{t("shell.allClear")}</div>
            ) : (
              <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto">
                {items.map((i) => (
                  <li key={i.key}>
                    <Link href={i.href} onClick={() => setOpen(false)} className="flex gap-3 px-4 py-3 hover:bg-card-soft">
                      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", i.tone === "neg" ? "bg-neg" : i.tone === "warn" ? "bg-warn" : "bg-brand")} />
                      <span>
                        <span className="block text-[14.5px] font-medium text-ink">{i.title}</span>
                        <span className="block text-[13px] text-muted">{i.sub}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function NewEntry() {
  const { t } = useSession();
  const entry = useEntry();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, () => setOpen(false));
  const items: { label: string; icon: typeof Plus; run: () => void }[] = [
    { label: t("action.addExpense"), icon: ArrowUpRight, run: () => entry.openTxn("expense") },
    { label: t("action.recordIncome"), icon: ArrowDownLeft, run: () => entry.openTxn("income") },
    { label: t("action.receivePayment"), icon: Wallet, run: () => entry.openTxn("payment_in") },
    { label: t("action.makePayment"), icon: ArrowUpRight, run: () => entry.openTxn("payment_out") },
    { label: t("action.transfer"), icon: ArrowLeftRight, run: () => entry.openTxn("transfer") },
    { label: t("action.addClient"), icon: UserPlus, run: () => entry.openParty("client") },
    { label: t("action.addVendor"), icon: Store, run: () => entry.openParty("vendor") },
  ];
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex h-11 items-center gap-2 rounded-2xl bg-brand px-5 text-[15px] font-semibold text-white shadow-[0_8px_24px_-8px_rgba(59,75,223,0.7)] hover:bg-brand-hover"
      >
        <Plus className="size-[18px]" strokeWidth={2.25} />
        <span className="hidden sm:inline">{t("action.newEntry")}</span>
      </button>
      <AnimatePresence>
        {open && (
          <motion.ul
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="absolute right-0 top-14 z-40 w-60 overflow-hidden rounded-2xl border border-line bg-card py-1.5 shadow-xl"
          >
            {items.map(({ label, icon: Icon, run }) => (
              <li key={label}>
                <button
                  onClick={() => {
                    setOpen(false);
                    run();
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-[14.5px] font-medium hover:bg-card-soft"
                >
                  <Icon className="size-4 text-muted" /> {label}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  // AppShell renders only client-side (after the session hydrates), so storage is safe here.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("engageo.sidebar") === "collapsed");
  const [mobile, setMobile] = useState(false);
  // Collapsed sidebar opens as an overlay while hovered (short delay so passing the mouse over it doesn't flicker).
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef<number | undefined>(undefined);
  const hoverIn = () => {
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeek(true), 150);
  };
  const hoverOut = () => {
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeek(false), 200);
  };
  const { org, t } = useSession();
  const assistant = useAssistant();
  const toggle = () =>
    setCollapsed((c) => {
      localStorage.setItem("engageo.sidebar", c ? "open" : "collapsed");
      setPeek(false);
      return !c;
    });

  return (
    <div className="flex min-h-screen">
      <div
        className={cn("no-print sticky top-0 z-40 hidden h-screen shrink-0 lg:block", collapsed && "w-[76px]")}
        onMouseEnter={collapsed ? hoverIn : undefined}
        onMouseLeave={collapsed ? hoverOut : undefined}
      >
        <div className={cn("h-full", collapsed && "absolute inset-y-0 left-0")}>
          <Sidebar collapsed={collapsed && !peek} peek={collapsed && peek} onToggle={toggle} />
        </div>
      </div>
      <AnimatePresence>
        {mobile && (
          <>
            <motion.div className="fixed inset-0 z-40 bg-black/50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMobile(false)} />
            <motion.div className="fixed inset-y-0 left-0 z-50 lg:hidden" initial={{ x: -260 }} animate={{ x: 0 }} exit={{ x: -260 }} transition={{ type: "tween", duration: 0.2 }}>
              <Sidebar collapsed={false} onNavigate={() => setMobile(false)} />
              <button className="absolute right-3 top-4 text-white/70" onClick={() => setMobile(false)} aria-label={t("shell.closeMenu")}>
                <X className="size-5" />
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>
      {/* On wide screens the assistant drawer sits beside the page instead of covering it. */}
      <div className={cn("flex min-w-0 flex-1 flex-col transition-[padding] duration-200", assistant.open && "xl:pr-[440px]")}>
        <header className="sticky top-0 z-30 flex h-[60px] items-center justify-between gap-3 border-b border-line bg-canvas/90 px-4 backdrop-blur sm:px-8">
          <div className="flex items-center gap-3">
            <button className="rounded-lg p-2 lg:hidden" onClick={() => setMobile(true)} aria-label={t("shell.openMenu")}>
              <Menu className="size-5" />
            </button>
            <Clock />
            {org?.is_demo && (
              <span className="hidden rounded-full bg-warn-soft px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.18em] text-warn sm:inline">
                {t("shell.demo")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Alerts />
            <NewEntry />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-8 sm:px-8 sm:py-10">{children}</main>
      </div>
    </div>
  );
}
