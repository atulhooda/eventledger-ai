"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Mic, Square } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { cn } from "@/lib/format";
import { useAiT } from "@/i18n/ai";
import { AssistantPanel } from "./AssistantPanel";
import { useAssistant } from "./AssistantProvider";

/**
 * The global mic: one tap opens the assistant and starts listening, from any page.
 * The drawer is non-modal, so a half-filled form underneath is left exactly as it was.
 */
export function FloatingAssistant() {
  const t = useAiT();
  const a = useAssistant();
  const path = usePathname();
  const onAssistantPage = path.startsWith("/assistant");
  const { open, setOpen } = a;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (onAssistantPage) return null;

  const press = () => {
    if (!a.open) {
      a.setOpen(true);
      if (a.speechAvailable && a.phase === "idle" && !a.handsFree) void a.toggleMic();
      return;
    }
    void a.toggleMic();
  };

  const busy = a.phase === "thinking";
  const active = a.phase === "listening" || a.phase === "speaking";

  return (
    <>
      <AnimatePresence>
        {a.open && (
          <motion.aside
            key="drawer"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "tween", duration: 0.22 }}
            className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[440px] flex-col border-l border-line shadow-2xl no-print"
            aria-label={t("ai.title")}
          >
            <AssistantPanel variant="drawer" onClose={() => a.setOpen(false)} />
          </motion.aside>
        )}
      </AnimatePresence>
      {!a.open && (
        <button
          onClick={press}
          aria-label={a.speechAvailable ? t("ai.mic.start") : t("ai.open")}
          title={a.speechAvailable ? t("ai.mic.start") : t("ai.open")}
          className={cn(
            "fixed bottom-5 right-5 z-40 grid size-16 place-items-center rounded-full bg-brand text-white no-print",
            "shadow-[0_12px_32px_-8px_rgba(59,75,223,0.8)] transition-transform hover:scale-105 hover:bg-brand-hover sm:bottom-8 sm:right-8",
          )}
        >
          {active && <span className="absolute inset-0 animate-ping rounded-full bg-brand/40" />}
          {busy ? (
            <Loader2 className="relative size-7 animate-spin" />
          ) : a.phase === "speaking" ? (
            <Square className="relative size-6 fill-current" />
          ) : (
            <Mic className="relative size-7" strokeWidth={2} />
          )}
          {a.openDrafts.length > 0 && (
            <span className="absolute -right-0.5 -top-0.5 grid min-w-6 place-items-center rounded-full border-2 border-canvas bg-warn px-1 text-[12px] font-bold">
              {a.openDrafts.length}
            </span>
          )}
        </button>
      )}
    </>
  );
}
