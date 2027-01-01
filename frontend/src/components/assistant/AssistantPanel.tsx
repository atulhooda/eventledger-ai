"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpRight,
  CheckCheck,
  Loader2,
  Maximize2,
  Mic,
  Plus,
  SendHorizontal,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Label, Segmented } from "@/components/ui";
import { cn } from "@/lib/format";
import { appHref } from "@/lib/routes";
import { useSession } from "@/lib/session";
import type { AiLanguage, AiMessage, AiMode } from "@/lib/types";
import { LANG_LABELS } from "@/i18n/dict";
import { SUGGESTIONS, useAiT, type AiKey } from "@/i18n/ai";
import { useAssistant, type Phase } from "./AssistantProvider";
import { DraftCard } from "./DraftCard";
import { ReceiptScanButton } from "./ReceiptScan";
import { ResultCard } from "./ResultCards";
import { Waveform } from "./Waveform";

const subscribeSecond = (cb: () => void) => {
  const id = setInterval(cb, 250);
  return () => clearInterval(id);
};

function Timer({ since }: { since: number }) {
  const now = useSyncExternalStore(subscribeSecond, () => Math.floor(Date.now() / 1000), () => 0);
  const s = Math.max(0, now - Math.floor(since / 1000));
  return <span className="num">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`}</span>;
}

export function AssistantPanel({ variant, onClose }: { variant: "drawer" | "page"; onClose?: () => void }) {
  const t = useAiT();
  const a = useAssistant();
  const scroller = useRef<HTMLDivElement>(null);
  const count = a.messages.length + (a.pendingText ? 1 : 0);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [count, a.openDrafts.length]);

  const ready = a.openDrafts.filter((d) => d.status === "ready");
  const needs = a.openDrafts.filter((d) => d.status === "needs_info");
  const confirmAllBusy = ready.some((d) => a.busyDrafts.has(d.id));

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* header */}
      <div className="flex items-center justify-between gap-2 border-b border-line bg-card px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-brand text-white">
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[15.5px] font-bold tracking-tight">{t("ai.title")}</div>
            <div className="truncate font-mono text-[10.5px] uppercase tracking-[0.2em] text-muted">
              {a.status ? (a.status.llm !== "offline" ? a.status.llm_model : t("ai.usage.basic")) : "…"}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <IconBtn label={t("ai.newChat")} onClick={a.newConversation}>
            <Plus className="size-[18px]" />
          </IconBtn>
          {variant === "drawer" && (
            <Link href="/assistant" onClick={onClose} className="rounded-lg p-2 text-muted hover:bg-black/5 hover:text-ink" title={t("ai.expand")} aria-label={t("ai.expand")}>
              <Maximize2 className="size-[18px]" />
            </Link>
          )}
          {onClose && (
            <IconBtn label={t("ai.close")} onClick={onClose}>
              <X className="size-[18px]" />
            </IconBtn>
          )}
        </div>
      </div>

      {/* controls */}
      <div className="space-y-2.5 border-b border-line bg-card px-4 pb-3 pt-2.5">
        <Segmented<AiMode>
          value={a.mode}
          onChange={(m) => void a.startMode(m)}
          options={(["chat", "daily", "review"] as AiMode[]).map((m) => ({ value: m, label: t(`ai.mode.${m}` as AiKey) }))}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
          <LanguagePicker value={a.language} onChange={a.setLanguage} />
          <Toggle on={a.voiceReplies} onChange={a.setVoiceReplies} disabled={!a.speechAvailable}>
            {a.voiceReplies ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />} {t("ai.voiceReplies")}
          </Toggle>
          <Toggle on={a.handsFree} onChange={a.setHandsFree} disabled={!a.speechAvailable} title={t("ai.handsFree.hint")}>
            <Mic className="size-3.5" /> {t("ai.handsFree")}
          </Toggle>
        </div>
      </div>

      {/* banners */}
      {a.status && a.status.llm === "offline" && (
        <div className="border-b border-line bg-warn-soft/60 px-4 py-2 text-[12.5px] text-warn">{t("ai.basicMode")}</div>
      )}
      {a.status && !a.status.speech && (
        <div className="border-b border-line bg-card-soft px-4 py-2 text-[12.5px] text-muted">{t("ai.voiceOff")}</div>
      )}

      {/* conversation */}
      <div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {a.messages.length === 0 && !a.pendingText && <Empty />}
        {a.messages.map((m) => (
          <Message key={m.id} m={m} />
        ))}
        {a.pendingText && (
          <>
            {a.pendingText !== "…" && <Bubble role="user">{a.pendingText}</Bubble>}
            <div className="flex items-center gap-2 text-[13px] text-muted">
              <Loader2 className="size-4 animate-spin" /> {t("ai.state.thinking")}
            </div>
          </>
        )}
      </div>

      {/* review tray */}
      <AnimatePresence>
        {a.openDrafts.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="border-t border-line bg-card"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="min-w-0">
                <Label dot={needs.length ? "warn" : "brand"} className="text-[10.5px]">
                  {t("ai.review.title")}
                </Label>
                <div className="mt-0.5 truncate text-[12.5px] text-muted">
                  {needs.length > 0 ? t("ai.review.needsInfo", { n: needs.length }) : t("ai.review.note")}
                </div>
              </div>
              {ready.length > 0 && (
                <Button size="sm" onClick={() => void a.confirm(ready)} loading={confirmAllBusy}>
                  <CheckCheck className="size-4" /> {t("ai.review.confirmAll", { n: ready.length })}
                </Button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* error */}
      {a.error && (
        <div role="alert" className="flex items-start justify-between gap-2 border-t border-neg/20 bg-neg-soft px-4 py-2 text-[13px] text-neg">
          <span>{a.error}</span>
          <button onClick={a.clearError} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
            <X className="size-4" />
          </button>
        </div>
      )}

      <Composer />
    </div>
  );
}

function IconBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={label} aria-label={label} className="rounded-lg p-2 text-muted hover:bg-black/5 hover:text-ink dark:hover:bg-white/5">
      {children}
    </button>
  );
}

function Toggle({
  on,
  onChange,
  disabled,
  title,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      role="switch"
      aria-checked={on}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!on)}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full border px-2.5 font-medium transition-colors disabled:opacity-40",
        on ? "border-brand bg-brand-soft text-brand" : "border-line-strong text-ink-2 hover:bg-card-soft",
      )}
    >
      {children}
    </button>
  );
}

function LanguagePicker({ value, onChange }: { value: AiLanguage; onChange: (l: AiLanguage) => void }) {
  const t = useAiT();
  const opts: AiLanguage[] = ["auto", "en", "hi", "mr"];
  return (
    <label className="flex items-center gap-1.5 text-muted">
      <span className="sr-only">{t("ai.lang")}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as AiLanguage)}
        className="h-7 rounded-full border border-line-strong bg-card px-2.5 text-[13px] font-medium text-ink-2 focus:border-brand focus:outline-none"
        aria-label={t("ai.lang")}
      >
        {opts.map((l) => (
          <option key={l} value={l}>
            {l === "auto" ? `${t("ai.lang")}: ${t("ai.lang.auto")}` : LANG_LABELS[l]}
          </option>
        ))}
      </select>
    </label>
  );
}

function Empty() {
  const t = useAiT();
  const a = useAssistant();
  const { prefs } = useSession();
  const intro = a.mode === "daily" ? t("ai.mode.daily.intro") : a.mode === "review" ? t("ai.mode.review.intro") : t("ai.empty.sub");
  return (
    <div className="pt-4">
      <div className="text-[22px] font-extrabold leading-tight tracking-tight">
        {t("ai.empty.title")}
        <span className="text-brand">.</span>
      </div>
      <p className="mt-1.5 text-[14px] text-muted">{intro}</p>
      {a.mode === "review" ? (
        <Button className="mt-4" onClick={() => void a.startMode("review").then(() => undefined)}>
          {t("ai.mode.review.start")}
        </Button>
      ) : (
        <div className="mt-5">
          <Label className="text-[10.5px]">{t("ai.suggestions")}</Label>
          <div className="mt-2 flex flex-col gap-2">
            {SUGGESTIONS[prefs.lang].map((s) => (
              <button
                key={s}
                onClick={() => void a.sendText(s)}
                className="rounded-xl border border-line bg-card px-3.5 py-2.5 text-left text-[14px] text-ink-2 hover:border-brand hover:text-brand"
              >
                “{s}”
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Bubble({ role, children, sub }: { role: "user" | "assistant"; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className={cn("flex flex-col", role === "user" ? "items-end" : "items-start")}>
      <div
        className={cn(
          "max-w-[88%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-relaxed",
          role === "user" ? "rounded-br-md bg-brand text-white" : "rounded-bl-md border border-line bg-card text-ink",
        )}
      >
        {children}
      </div>
      {sub && <div className="mt-1 px-1 text-[11.5px] text-muted">{sub}</div>}
    </div>
  );
}

function Message({ m }: { m: AiMessage }) {
  const t = useAiT();
  const p = m.payload;
  if (m.role === "user") {
    return (
      <Bubble role="user" sub={p.source === "voice" ? `🎙 ${t("ai.heard")}` : undefined}>
        {m.text}
      </Bubble>
    );
  }
  const actions = (p.actions ?? []).filter((x) => x.type === "navigate" && x.path.startsWith("/") && !x.path.startsWith("//"));
  return (
    <div className="space-y-2.5">
      <Bubble role="assistant">{m.text}</Bubble>
      {p.fallback && <div className="px-1 text-[12px] text-warn">{t("ai.fallback")}</div>}
      {(p.cards ?? []).map((c, i) => (
        <ResultCard key={i} card={c} />
      ))}
      {(p.drafts ?? []).map((d) => (
        <DraftCard key={d.id} draft={d} compact />
      ))}
      {actions.map((x) => (
        <Link
          key={x.path}
          href={appHref(x.path)}
          className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-card px-3 py-1.5 text-[13px] font-semibold text-brand hover:border-brand"
        >
          {x.label} <ArrowUpRight className="size-3.5" />
        </Link>
      ))}
    </div>
  );
}

function Composer() {
  const t = useAiT();
  const a = useAssistant();
  const [text, setText] = useState("");
  const busy = a.phase === "thinking";
  const send = () => {
    if (!text.trim() || busy) return;
    void a.sendText(text);
    setText("");
  };
  const label: Record<Phase, string> = {
    idle: t("ai.state.idle"),
    listening: a.handsFree ? t("ai.state.handsfree") : t("ai.state.listening"),
    thinking: t("ai.state.thinking"),
    speaking: t("ai.state.speaking"),
  };
  return (
    <div className="border-t border-line bg-card px-4 pb-4 pt-3">
      <div className="flex items-center gap-3">
        <MicButton />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2 text-[13px]">
            <span className={cn("truncate font-medium", a.phase === "idle" ? "text-muted" : "text-brand")} aria-live="polite">
              {label[a.phase]}
            </span>
            {a.phase === "listening" && a.recordStartedAt && (
              <span className="flex shrink-0 items-center gap-2 text-muted">
                <Timer since={a.recordStartedAt} />
                <button onClick={() => void a.cancelRecording()} className="text-[12px] underline hover:text-ink">
                  {t("ai.mic.cancel")}
                </button>
              </span>
            )}
          </div>
          <Waveform phase={a.phase} levelRef={a.levelRef} className="mt-1.5 h-8 w-full" />
        </div>
      </div>
      <div className="mt-3 flex items-end gap-2">
        <textarea
          value={text}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={t("ai.input.placeholder")}
          aria-label={t("ai.input.placeholder")}
          className="max-h-32 min-h-16 flex-1 resize-none rounded-xl border border-line-strong bg-card px-3.5 py-2.5 text-[14.5px] text-ink placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/15"
        />
        <Button onClick={send} disabled={!text.trim() || busy} className="h-11 w-11 shrink-0 px-0" aria-label={t("ai.send")} title={t("ai.send")}>
          <SendHorizontal className="size-[18px]" />
        </Button>
      </div>
      <div className="mt-2.5 flex items-center justify-between">
        <ReceiptScanButton variant="ghost" />
        <span className="text-[11.5px] text-faint">{t("ai.review.note")}</span>
      </div>
    </div>
  );
}

export function MicButton({ size = "lg" }: { size?: "lg" | "md" }) {
  const t = useAiT();
  const a = useAssistant();
  const listening = a.phase === "listening";
  const speaking = a.phase === "speaking";
  const thinking = a.phase === "thinking";
  const label = speaking ? t("ai.stopSpeaking") : listening && !a.handsFree ? t("ai.mic.stop") : t("ai.mic.start");
  return (
    <button
      onClick={() => void a.toggleMic()}
      disabled={thinking && !a.handsFree}
      aria-label={label}
      title={a.speechAvailable ? label : t("ai.voiceOff")}
      aria-pressed={listening}
      className={cn(
        "relative grid shrink-0 place-items-center rounded-full text-white transition-all disabled:opacity-60",
        size === "lg" ? "size-14" : "size-11",
        a.speechAvailable ? "bg-brand shadow-[0_8px_24px_-8px_rgba(59,75,223,0.75)] hover:bg-brand-hover" : "bg-faint",
        listening && "scale-105",
      )}
    >
      {listening && <span className="absolute inset-0 animate-ping rounded-full bg-brand/40" />}
      {thinking ? (
        <Loader2 className="relative size-6 animate-spin" />
      ) : speaking || (listening && !a.handsFree) ? (
        <Square className="relative size-5 fill-current" />
      ) : (
        <Mic className="relative size-6" />
      )}
    </button>
  );
}
