"use client";

import { Check, ChevronDown, Plus, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fmt } from "@/i18n/dict";
import { cn } from "@/lib/format";
import { useSession } from "@/lib/session";

export type SearchOption = {
  value: string;
  label: string;
  /** Shown under the label and also searched (phone, company, city, date…). */
  hint?: string | null;
};

/** How many matches are drawn at once; the rest are reached by typing more. */
const SHOWN = 60;

/** Space (px) below and above the element inside whatever clips it: a scrolling parent or the window. */
function roomAround(el: HTMLElement): { below: number; above: number } {
  const box = el.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll" || o === "hidden") {
      const r = p.getBoundingClientRect();
      top = Math.max(top, r.top);
      bottom = Math.min(bottom, r.bottom);
      break;
    }
  }
  return { below: bottom - box.bottom, above: box.top - top };
}

function norm(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * A picker for long lists (clients, vendors, events): type to filter, arrows + Enter to pick.
 * The empty value ("") is the "none" choice, shown as `noneLabel`.
 */
export function SearchSelect({
  value,
  onChange,
  options,
  noneLabel,
  placeholder,
  onCreate,
  createLabel,
  className,
  compact,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SearchOption[];
  /** Label of the empty choice. Without it the choice can still be cleared with ×. */
  noneLabel?: string;
  placeholder?: string;
  /** Offers "+ Add …" at the end of the list; gets what was typed. */
  onCreate?: (typed: string) => void;
  createLabel?: (typed: string) => string;
  className?: string;
  /** Smaller, for filter bars. */
  compact?: boolean;
  "aria-label"?: string;
}) {
  const { t } = useSession();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [up, setUp] = useState(false);

  const selected = options.find((o) => o.value === value) ?? null;

  const matches = useMemo(() => {
    const words = norm(text).split(" ").filter(Boolean);
    if (!words.length) return options;
    return options.filter((o) => {
      const hay = norm(`${o.label} ${o.hint ?? ""}`);
      return words.every((w) => hay.includes(w));
    });
  }, [options, text]);

  const shown = matches.slice(0, SHOWN);
  const showNone = !!noneLabel && !text.trim();
  const showCreate = !!onCreate && !!text.trim() && !options.some((o) => norm(o.label) === norm(text));
  // Rows in keyboard order: [none?] + shown + [create?]
  const rows: ({ kind: "none" } | { kind: "opt"; o: SearchOption } | { kind: "create" })[] = [
    ...(showNone ? [{ kind: "none" as const }] : []),
    ...shown.map((o) => ({ kind: "opt" as const, o })),
    ...(showCreate ? [{ kind: "create" as const }] : []),
  ];

  function openList() {
    setText("");
    const i = rows.findIndex((r) => (r.kind === "opt" ? r.o.value === value : r.kind === "none" && !value));
    setActive(Math.max(i, 0));
    if (root.current) {
      const room = roomAround(root.current);
      setUp(room.below < 320 && room.above > room.below);
    }
    setOpen(true);
  }

  function close() {
    setOpen(false);
    setText("");
  }

  function choose(i: number) {
    const r = rows[i];
    if (!r) return;
    if (r.kind === "none") onChange("");
    else if (r.kind === "opt") onChange(r.o.value);
    else onCreate?.(text.trim());
    close();
    input.current?.blur();
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const h = compact ? "h-9 text-[14px]" : "h-11 text-[15px]";

  return (
    <div ref={root} className={cn("relative", className)}>
      <div className="relative">
        <Search
          className={cn(
            "pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint transition-opacity",
            open ? "opacity-100" : "opacity-0",
          )}
        />
        <input
          ref={input}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && rows[active] ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          autoComplete="off"
          spellCheck={false}
          className={cn(
            "w-full rounded-xl border border-line-strong bg-card pr-14 text-ink placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/15",
            h,
            open ? "pl-9" : "pl-3.5",
            !open && !selected && noneLabel && "placeholder:text-ink",
          )}
          value={open ? text : (selected?.label ?? "")}
          placeholder={open ? (placeholder ?? t("picker.typeToSearch")) : (noneLabel ?? placeholder ?? "")}
          onFocus={() => !open && openList()}
          onMouseDown={() => {
            if (!open && document.activeElement === input.current) openList();
          }}
          onChange={(e) => {
            if (!open) setOpen(true);
            setText(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              if (!open) openList();
              else setActive((a) => Math.min(a + 1, rows.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter") {
              if (open) {
                e.preventDefault();
                choose(active);
              }
            } else if (e.key === "Escape") {
              if (open) {
                e.preventDefault();
                e.stopPropagation();
                close();
              }
            } else if (e.key === "Tab") {
              close();
            }
          }}
        />
        <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
          {value && !open && (
            <button
              type="button"
              tabIndex={-1}
              className="rounded-md p-1 text-faint hover:bg-black/5 hover:text-ink"
              aria-label={t("picker.clear")}
              onClick={() => onChange("")}
            >
              <X className="size-3.5" />
            </button>
          )}
          <ChevronDown className="pointer-events-none size-4 text-muted" />
        </div>
      </div>

      {open && (
        <div
          className={cn(
            "absolute left-0 right-0 z-[60] overflow-hidden rounded-xl border border-line bg-card shadow-2xl",
            up ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          <ul ref={list} id={`${id}-list`} role="listbox" className="max-h-72 overflow-y-auto py-1">
            {rows.map((r, i) => {
              const isSel = r.kind === "opt" ? r.o.value === value : r.kind === "none" ? !value : false;
              return (
                <li
                  key={r.kind === "opt" ? r.o.value : r.kind}
                  id={`${id}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={isSel}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 px-3.5 py-2 text-[14.5px]",
                    i === active && "bg-brand-soft",
                    r.kind === "create" && "border-t border-line font-semibold text-brand",
                    r.kind === "none" && "text-muted",
                  )}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(i)}
                >
                  {r.kind === "create" ? (
                    <>
                      <Plus className="size-4 shrink-0" />
                      <span className="truncate">{createLabel ? createLabel(text.trim()) : `+ ${text.trim()}`}</span>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ink">{r.kind === "none" ? noneLabel : r.o.label}</span>
                        {r.kind === "opt" && r.o.hint && <span className="block truncate text-[12.5px] text-muted">{r.o.hint}</span>}
                      </span>
                      {isSel && <Check className="size-4 shrink-0 text-brand" />}
                    </>
                  )}
                </li>
              );
            })}
            {shown.length === 0 && !showCreate && (
              <li className="px-3.5 py-3 text-[14px] text-muted">{t("picker.noMatch")}</li>
            )}
          </ul>
          {matches.length > SHOWN && (
            <div className="border-t border-line bg-card-soft px-3.5 py-1.5 text-[12.5px] text-muted">
              {fmt(t("picker.more"), { n: matches.length - SHOWN })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
