"use client";

import * as RD from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Inbox, Loader2, X } from "lucide-react";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { cn, formatCompact, formatINR, paiseToInput, parseRupeesToPaise } from "@/lib/format";
import { useSession } from "@/lib/session";

/* ------------------------------------------------------------------ Button */

type Variant = "primary" | "secondary" | "ghost" | "dark" | "danger";
const variants: Record<Variant, string> = {
  primary:
    "bg-brand text-white hover:bg-brand-hover shadow-[0_6px_20px_-6px_rgba(59,75,223,0.55)] disabled:shadow-none",
  secondary: "bg-card text-ink border border-line-strong hover:bg-card-soft",
  ghost: "text-ink-2 hover:bg-black/5 dark:hover:bg-white/5",
  dark: "bg-ink text-card hover:opacity-90",
  danger: "bg-neg text-white hover:opacity-90",
};

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg"; loading?: boolean }
>(function Button({ variant = "primary", size = "md", loading, className, children, disabled, ...rest }, ref) {
  const sizes = { sm: "h-8 px-3 text-[13px] rounded-lg", md: "h-10 px-4 text-[14px] rounded-xl", lg: "h-12 px-6 text-[15px] rounded-2xl" };
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(
        "inline-flex items-center justify-center gap-2 font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap",
        sizes[size],
        variants[variant],
        className,
      )}
      {...rest}
    >
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
});

/* ------------------------------------------------------------------ Form controls */

const control =
  "w-full h-11 rounded-xl border border-line-strong bg-card px-3.5 text-[15px] text-ink placeholder:text-faint focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 disabled:opacity-60";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cn(control, className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cn(control, "h-auto min-h-20 py-2.5", className)} {...rest} />;
  },
);

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, children, ...rest },
  ref,
) {
  return (
    <select ref={ref} className={cn(control, "pr-8 appearance-auto", className)} {...rest}>
      {children}
    </select>
  );
});

export function Field({
  label,
  hint,
  error,
  children,
  className,
  required,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
  required?: boolean;
}) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 block text-[14px] font-medium text-ink">
        {label}
        {required && <span className="text-neg"> *</span>}
      </span>
      {children}
      {error ? (
        <span className="mt-1 block text-[13px] text-neg">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-[13px] text-muted">{hint}</span>
      ) : null}
    </label>
  );
}

/** Rupee input that holds integer paise. Accepts "35000", "35,000", "3.5 lakh", "45k". */
export function MoneyInput({
  value,
  onChange,
  autoFocus,
  placeholder = "0",
  className,
  id,
  large,
}: {
  value: number | null;
  onChange: (paise: number | null) => void;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
  id?: string;
  large?: boolean;
}) {
  const { t } = useSession();
  const [text, setText] = useState(paiseToInput(value));
  const parsedText = parseRupeesToPaise(text);
  // If the parent changed the value (e.g. a reset), show the parent's value; else keep what was typed.
  const inSync = parsedText === value || (value == null && parsedText == null);
  const shown = inSync ? text : paiseToInput(value);
  const parsed = parseRupeesToPaise(shown);
  const bad = shown.trim() !== "" && parsed == null;
  return (
    <div className={className}>
      <div className="relative">
        <span
          className={cn(
            "pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted",
            large ? "text-2xl font-semibold" : "text-[15px]",
          )}
        >
          ₹
        </span>
        <input
          id={id}
          inputMode="decimal"
          autoFocus={autoFocus}
          placeholder={placeholder}
          value={shown}
          onChange={(e) => {
            setText(e.target.value);
            onChange(parseRupeesToPaise(e.target.value));
          }}
          className={cn(
            control,
            "num",
            large ? "h-16 pl-10 text-3xl font-bold tracking-tight" : "pl-8",
            bad && "border-neg focus:border-neg focus:ring-neg/15",
          )}
        />
      </div>
      {shown && parsed != null && /[a-z]/i.test(shown) && (
        <span className="mt-1 block text-[13px] text-muted num">= {formatINR(parsed)}</span>
      )}
      {bad && <span className="mt-1 block text-[13px] text-neg">{t("ui.amountHint")}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ Surfaces */

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("rounded-2xl border border-line bg-card shadow-card", className)} {...rest}>
      {children}
    </div>
  );
}

/** Mono, upper-case, letter-spaced label — the Engageo signature. */
export function Label({ children, className, dot }: { children: ReactNode; className?: string; dot?: "brand" | "pos" | "neg" | "warn" }) {
  const dots = { brand: "bg-brand", pos: "bg-pos", neg: "bg-neg", warn: "bg-warn" };
  return (
    <div className={cn("flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.22em] text-muted", className)}>
      {dot && <span className={cn("size-1.5 rounded-full", dots[dot])} />}
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  sub,
  actions,
  dot = "brand",
}: {
  eyebrow: string;
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  dot?: "brand" | "pos";
}) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <Label dot={dot}>{eyebrow}</Label>
        <h1 className="mt-3 text-[40px] font-extrabold leading-[1.02] tracking-[-0.035em] text-ink sm:text-[52px]">
          {title}
          <span className="text-brand">.</span>
        </h1>
        {sub && <p className="mt-2 max-w-2xl text-[16px] text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 no-print">{actions}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ Pills / tabs */

export function Pills<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; count?: number }[];
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap gap-2", className)} role="tablist">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-9 rounded-full px-4 text-[14px] font-semibold transition-colors",
              active ? "bg-ink text-card" : "border border-line-strong bg-card/60 text-ink-2 hover:bg-card",
            )}
          >
            {o.label}
            {o.count != null && <span className={cn("ml-1.5", active ? "opacity-70" : "text-faint")}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
}) {
  return (
    <div className="mb-6 flex gap-1 overflow-x-auto border-b border-line" role="tablist">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "-mb-px whitespace-nowrap border-b-2 px-4 pb-3 pt-1 text-[15px] font-semibold transition-colors",
              active ? "border-brand text-brand" : "border-transparent text-ink-2 hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  className?: string;
}) {
  return (
    <div className={cn("inline-flex rounded-xl border border-line-strong bg-card p-1", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-lg px-3 py-1.5 text-[13px] font-semibold transition-colors",
            o.value === value ? "bg-brand text-white" : "text-ink-2 hover:bg-black/5 dark:hover:bg-white/5",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ Data display */

export function Money({
  paise,
  compact,
  tone,
  className,
  sign,
}: {
  paise: number | null | undefined;
  compact?: boolean;
  tone?: "auto" | "pos" | "neg" | "muted";
  className?: string;
  sign?: boolean;
}) {
  const t =
    tone === "auto"
      ? (paise ?? 0) > 0
        ? "text-pos"
        : (paise ?? 0) < 0
          ? "text-neg"
          : ""
      : tone === "pos"
        ? "text-pos"
        : tone === "neg"
          ? "text-neg"
          : tone === "muted"
            ? "text-muted"
            : "";
  return (
    <span className={cn("num", t, className)} title={formatINR(paise)}>
      {compact ? formatCompact(paise) : formatINR(paise, { sign })}
    </span>
  );
}

export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "pos" | "neg" | "warn" | "brand";
  className?: string;
}) {
  const tones = {
    neutral: "bg-black/[0.05] text-ink-2 dark:bg-white/10",
    pos: "bg-pos-soft text-pos",
    neg: "bg-neg-soft text-neg",
    warn: "bg-warn-soft text-warn",
    brand: "bg-brand-soft text-brand",
  };
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold", tones[tone], className)}>
      {children}
    </span>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone,
  onClick,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "brand" | "pos" | "neg";
  onClick?: () => void;
}) {
  const tones = { brand: "text-brand", pos: "text-pos", neg: "text-neg" };
  const Comp = onClick ? "button" : "div";
  return (
    <Card className={cn("p-6 text-left", onClick && "transition-shadow hover:shadow-md")}>
      <Comp onClick={onClick} className="block w-full text-left">
        <Label>{label}</Label>
        <div className={cn("mt-4 text-[34px] font-extrabold leading-none tracking-tight num", tone && tones[tone])}>{value}</div>
        {sub && <div className="mt-3 text-[14.5px] text-muted">{sub}</div>}
      </Comp>
    </Card>
  );
}

export function ProgressBar({ bp, alert }: { bp: number | null; alert?: "none" | "warning" | "over" }) {
  const pctW = Math.min(100, Math.max(0, (bp ?? 0) / 100));
  const color = alert === "over" ? "bg-neg" : alert === "warning" ? "bg-warn" : "bg-brand";
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
      <motion.div
        className={cn("h-full rounded-full", color)}
        initial={{ width: 0 }}
        animate={{ width: `${pctW}%` }}
        transition={{ duration: 0.6, ease: "easeOut" }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ States */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-xl bg-black/[0.06] dark:bg-white/10", className)} />;
}

export function EmptyState({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-card-soft px-6 py-14 text-center">
      <Inbox className="mb-3 size-6 text-faint" />
      <div className="text-[17px] font-semibold text-ink">{title}</div>
      {sub && <div className="mt-1 max-w-md text-[15px] text-muted">{sub}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useSession();
  const msg = error instanceof Error ? error.message : t("state.error");
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-neg/30 bg-neg-soft p-5 text-neg">
      <AlertTriangle className="mt-0.5 size-5 shrink-0" />
      <div className="flex-1">
        <div className="font-semibold">{t("ui.couldNotLoad")}</div>
        <div className="text-[14px] opacity-90">{msg}</div>
      </div>
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {t("state.retry")}
        </Button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Dialog */

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const { t } = useSession();
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <RD.Portal forceMount>
            <RD.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              />
            </RD.Overlay>
            <RD.Content asChild forceMount aria-describedby={description ? undefined : undefined}>
              <motion.div
                initial={{ opacity: 0, y: 16, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.98 }}
                transition={{ duration: 0.18 }}
                className={cn(
                  "fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[92vh] w-full flex-col rounded-t-3xl border border-line bg-card shadow-2xl sm:bottom-auto sm:top-[6vh] sm:rounded-3xl",
                  wide ? "sm:max-w-3xl" : "sm:max-w-xl",
                )}
              >
                <div className="flex items-start justify-between gap-4 border-b border-line px-6 pb-4 pt-5">
                  <div>
                    <RD.Title className="text-[20px] font-bold tracking-tight text-ink">{title}</RD.Title>
                    {description ? (
                      <RD.Description className="mt-0.5 text-[14px] text-muted">{description}</RD.Description>
                    ) : (
                      <RD.Description className="sr-only">{title}</RD.Description>
                    )}
                  </div>
                  <RD.Close className="rounded-lg p-1.5 text-muted hover:bg-black/5" aria-label={t("common.close")}>
                    <X className="size-5" />
                  </RD.Close>
                </div>
                <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
                {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>}
              </motion.div>
            </RD.Content>
          </RD.Portal>
        )}
      </AnimatePresence>
    </RD.Root>
  );
}

/* ------------------------------------------------------------------ Toasts */

type Toast = { id: number; text: string; tone: "pos" | "neg" | "neutral" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"] = "pos") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="no-print pointer-events-none fixed bottom-5 right-5 z-[60] flex flex-col gap-2" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              className={cn(
                "pointer-events-auto flex max-w-sm items-center gap-2 rounded-2xl px-4 py-3 text-[14.5px] font-medium shadow-lg",
                t.tone === "neg" ? "bg-neg text-white" : "bg-ink text-card",
              )}
            >
              {t.tone === "pos" && <span className="size-2 rounded-full bg-pos" />}
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return useContext(ToastCtx);
}

/* ------------------------------------------------------------------ Table */

export function Table({ head, children, className }: { head: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="overflow-x-auto">
        <table className="w-full text-[15px]">
          <thead className="bg-card-soft">
            <tr className="border-b border-line text-left font-mono text-[11.5px] uppercase tracking-[0.2em] text-muted">
              {head}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">{children}</tbody>
        </table>
      </div>
    </Card>
  );
}

export function Th({ children, right, className }: { children?: ReactNode; right?: boolean; className?: string }) {
  return <th className={cn("px-5 py-3.5 font-medium", right && "text-right", className)}>{children}</th>;
}

export function Td({ children, right, className }: { children?: ReactNode; right?: boolean; className?: string }) {
  return <td className={cn("px-5 py-4 align-top", right && "text-right", className)}>{children}</td>;
}

export function useStableId() {
  return useId();
}
