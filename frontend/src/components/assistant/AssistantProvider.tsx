"use client";

/**
 * Global assistant state, mounted once in the app layout so it survives page navigation.
 *
 * Voice turn state machine (half-duplex: the user and the assistant never talk at once):
 *
 *   idle ──mic──▶ listening ──stop / end of speech──▶ thinking ──reply──▶ speaking ──▶ idle
 *                     ▲                                  │                  │
 *                     └──────────── barge-in (user talks over the reply) ◀──┘
 *
 * - Every turn gets a number. A reply that arrives after a newer turn started is still
 *   shown (the server has stored it) but is never spoken: no stale answers out loud.
 * - Hands-free mode keeps the mic open with voice-activity detection. While the assistant is
 *   thinking the mic is gated off; while it speaks only clearly louder speech counts, and that
 *   stops playback (barge-in). Browser echo cancellation removes most of our own voice, and a
 *   short guard after playback stops the tail of a reply from being heard as a new turn.
 * - Nothing here confirms anything: confirmation is an explicit user action on a draft (or a
 *   whole-utterance "yes" that the server checks against the drafts it showed).
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  Suspense,
  type ReactNode,
} from "react";
import { api, ApiError, newIdempotencyKey } from "@/lib/api";
import { useInvalidateFinancials } from "@/lib/queries";
import { appHref, eventIdOnPage } from "@/lib/routes";
import { useSession } from "@/lib/session";
import type { AiConversation, AiDraft, AiLanguage, AiMessage, AiMode, AiStatus, AiTurn, Lang } from "@/lib/types";
import { MicError, MicRecorder, type MicErrorCode } from "@/lib/voice/recorder";
import { ReplyPlayer } from "@/lib/voice/player";
import { aiTranslate, type AiKey } from "@/i18n/ai";

export type Phase = "idle" | "listening" | "thinking" | "speaking";

interface AssistantCtx {
  open: boolean;
  setOpen: (o: boolean) => void;
  status: AiStatus | undefined;
  conversationId: string | null;
  conversation: AiConversation | undefined;
  mode: AiMode;
  messages: AiMessage[];
  pendingText: string | null;
  openDrafts: AiDraft[];
  latest: (d: AiDraft) => AiDraft;
  phase: Phase;
  handsFree: boolean;
  setHandsFree: (on: boolean) => void;
  voiceReplies: boolean;
  setVoiceReplies: (on: boolean) => void;
  language: AiLanguage;
  setLanguage: (l: AiLanguage) => void;
  levelRef: React.RefObject<number>;
  recordStartedAt: number | null;
  error: string | null;
  clearError: () => void;
  pageEventId: string | null;
  sendText: (text: string) => Promise<void>;
  toggleMic: () => Promise<void>;
  cancelRecording: () => Promise<void>;
  stopSpeaking: () => void;
  startMode: (mode: AiMode) => Promise<void>;
  newConversation: () => void;
  loadConversation: (id: string) => void;
  confirm: (drafts: AiDraft[]) => Promise<void>;
  patchDraft: (d: AiDraft, changes: Record<string, unknown>) => Promise<AiDraft | null>;
  discardDraft: (d: AiDraft) => Promise<void>;
  busyDrafts: Set<string>;
  speechAvailable: boolean;
}

const Ctx = createContext<AssistantCtx | null>(null);
const PREFS_KEY = "engageo.ai.prefs.v1";

type Prefs = { language: AiLanguage; voiceReplies: boolean };

function loadPrefs(): Prefs {
  try {
    return { language: "auto", voiceReplies: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return { language: "auto", voiceReplies: true };
  }
}

const REVIEW_STARTER: Record<Lang, string> = {
  en: "Give me today's review",
  hi: "आज का हिसाब बताओ",
  mr: "दिवसाचा आढावा द्या",
};

/**
 * Reports the event on screen (/events/view?id=<uuid>) to the provider. It reads the query
 * string, so it sits in its own <Suspense>: useSearchParams() in the provider itself would make
 * the whole app shell skip static prerendering. It re-reports on a query-only move between two
 * event pages.
 */
function PageEventWatcher({ onChange }: { onChange: (id: string | null) => void }) {
  const id = eventIdOnPage(usePathname(), useSearchParams());
  useEffect(() => {
    onChange(id);
  }, [id, onChange]);
  return null;
}

export function AssistantProvider({ children }: { children: ReactNode }) {
  const { orgId, prefs: uiPrefs } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const invalidate = useInvalidateFinancials();
  const uiLang = uiPrefs.lang;
  const tr = useCallback((k: AiKey) => aiTranslate(uiLang, k), [uiLang]);

  const convKey = `engageo.ai.conv.${orgId}`;
  const [open, setOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(() => sessionStorage.getItem(convKey));
  const [phase, setPhaseState] = useState<Phase>("idle");
  const [handsFree, setHandsFreeState] = useState(false);
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [error, setError] = useState<string | null>(null);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [recordStartedAt, setRecordStartedAt] = useState<number | null>(null);
  const [settled, setSettled] = useState<Record<string, AiDraft>>({});
  const [busyDrafts, setBusy] = useState<Set<string>>(new Set());
  const [nextMode, setNextMode] = useState<AiMode>("chat");

  const levelRef = useRef(0);
  const phaseRef = useRef<Phase>("idle");
  const handsFreeRef = useRef(false);
  const turnRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const recorderRef = useRef<MicRecorder | null>(null);
  const playerRef = useRef<ReplyPlayer | null>(null);
  const convRef = useRef<string | null>(conversationId);
  const modeRef = useRef<AiMode>("chat");

  // The event on screen, set by <PageEventWatcher> below; null on every other page.
  const [pageEventId, setPageEventId] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ["ai", orgId, "status"],
    queryFn: () => api.ai.status(),
    enabled: !!orgId,
    staleTime: 5 * 60_000,
  }).data;
  const speechAvailable = !!status?.speech;

  const convQuery = useQuery({
    queryKey: ["ai", orgId, "conversation", conversationId],
    queryFn: async (): Promise<AiConversation | null> => {
      try {
        return await api.ai.conversation(conversationId!);
      } catch (e) {
        // A stored conversation that no longer exists (expired / deleted) is simply forgotten.
        if (e instanceof ApiError && e.status === 404) {
          sessionStorage.removeItem(convKey);
          if (convRef.current === conversationId) convRef.current = null;
          return null;
        }
        throw e;
      }
    },
    enabled: !!orgId && !!conversationId,
  });
  const conversation = convQuery.data ?? undefined;
  const mode: AiMode = conversation?.mode ?? nextMode;
  useEffect(() => {
    modeRef.current = mode; // turns sent from a loaded conversation keep its mode
  }, [mode]);

  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
    const rec = recorderRef.current;
    if (rec?.active && handsFreeRef.current) {
      rec.setGate(p === "thinking" ? "closed" : p === "speaking" ? "barge" : "open");
    }
  }, []);

  const savePrefs = (p: Partial<Prefs>) =>
    setPrefsState((old) => {
      const next = { ...old, ...p };
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      return next;
    });

  const rememberConversation = useCallback(
    (id: string | null) => {
      convRef.current = id;
      setConversationId(id);
      if (id) sessionStorage.setItem(convKey, id);
      else sessionStorage.removeItem(convKey);
    },
    [convKey],
  );

  const ensureConversation = useCallback(async (): Promise<string> => {
    if (convRef.current) return convRef.current;
    const c = await api.ai.createConversation(modeRef.current);
    qc.setQueryData(["ai", orgId, "conversation", c.id], c);
    rememberConversation(c.id);
    void qc.invalidateQueries({ queryKey: ["ai", orgId, "conversations"] });
    return c.id;
  }, [qc, orgId, rememberConversation]);

  const describe = useCallback(
    (e: unknown): string => {
      if (e instanceof MicError) return tr(`ai.err.${e.code}` as AiKey);
      if (e instanceof ApiError) return e.message;
      return tr("ai.err.generic");
    },
    [tr],
  );

  // ------------------------------------------------------------------ applying a turn

  const applyTurn = useCallback(
    (turn: AiTurn) => {
      qc.setQueryData<AiConversation | null>(["ai", orgId, "conversation", turn.conversation_id], (old) => {
        const base: AiConversation = old ?? {
          id: turn.conversation_id,
          mode: modeRef.current,
          title: null,
          messages: [],
          open_drafts: [],
        };
        const ids = new Set([turn.user_message.id, turn.message.id]);
        return {
          ...base,
          messages: [...base.messages.filter((m) => !ids.has(m.id)), turn.user_message, turn.message],
          open_drafts: turn.open_drafts,
          awaiting: turn.awaiting,
        };
      });
      const p = turn.message.payload;
      if (p.drafts?.length) {
        setSettled((s) => {
          const n = { ...s };
          for (const d of p.drafts!) n[d.id] = d;
          return n;
        });
      }
      if (p.outcomes?.some((o) => o.saved)) {
        void invalidate();
        void qc.invalidateQueries({ queryKey: ["ai", orgId, "conversation", turn.conversation_id] });
      }
      const nav = p.actions?.find((a) => a.type === "navigate");
      // Only in-app paths built by the server's navigate tool are followed.
      if (nav && nav.path.startsWith("/") && !nav.path.startsWith("//") && !(p.drafts?.length ?? 0)) {
        router.push(appHref(nav.path));
      }
    },
    [qc, orgId, invalidate, router],
  );

  // ------------------------------------------------------------------ speaking

  const stopSpeaking = useCallback(() => {
    playerRef.current?.stop();
    if (phaseRef.current === "speaking") setPhase(handsFreeRef.current ? "listening" : "idle");
  }, [setPhase]);

  const speak = useCallback(
    async (text: string, turn: number, convId: string) => {
      if (!text.trim() || !speechAvailable || !prefs.voiceReplies) return;
      setPhase("speaking");
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const blob = await api.ai.tts({ text, language: prefs.language, conversation_id: convId }, ctrl.signal);
        if (turn !== turnRef.current) return; // a newer turn started meanwhile
        playerRef.current ??= new ReplyPlayer();
        await playerRef.current.play(blob);
      } catch (e) {
        if ((e as Error).name !== "AbortError" && turn === turnRef.current) setError(tr("ai.ttsFailed"));
      } finally {
        if (turn === turnRef.current && phaseRef.current === "speaking") {
          // Brief guard so the tail of our own reply can't open a new turn.
          if (handsFreeRef.current) {
            recorderRef.current?.setGate("closed");
            setTimeout(() => {
              if (turn === turnRef.current) setPhase("listening");
            }, 350);
          } else setPhase("idle");
        }
      }
    },
    [speechAvailable, prefs.voiceReplies, prefs.language, setPhase, tr],
  );

  const settle = useCallback(
    (turn: number) => {
      if (turn === turnRef.current && phaseRef.current === "thinking") {
        setPhase(handsFreeRef.current ? "listening" : "idle");
      }
    },
    [setPhase],
  );

  // ------------------------------------------------------------------ sending

  const beginTurn = useCallback(() => {
    playerRef.current?.stop();
    abortRef.current?.abort();
    turnRef.current += 1;
    setError(null);
    setPhase("thinking");
    return turnRef.current;
  }, [setPhase]);

  const sendText = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t) return;
      const turn = beginTurn();
      setPendingText(t);
      try {
        const cid = await ensureConversation();
        const out = await api.ai.send(
          cid,
          { text: t, language: prefs.language, page_event_id: pageEventId, mode: modeRef.current },
          newIdempotencyKey(),
        );
        applyTurn(out);
        if (turn === turnRef.current && handsFreeRef.current) {
          await speak(out.message.text, turn, cid);
        }
      } catch (e) {
        if (turn === turnRef.current) setError(describe(e));
      } finally {
        setPendingText(null);
        settle(turn);
      }
    },
    [beginTurn, ensureConversation, prefs.language, pageEventId, applyTurn, speak, describe, settle],
  );

  const sendVoice = useCallback(
    async (wav: Blob) => {
      const turn = beginTurn();
      setPendingText("…");
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      let cid: string | null = null;
      try {
        cid = await ensureConversation();
        const out = await api.ai.voice(
          cid,
          wav,
          { language: prefs.language, page_event_id: pageEventId, mode: modeRef.current },
          newIdempotencyKey(),
          ctrl.signal,
        );
        applyTurn(out);
        if (turn === turnRef.current) await speak(out.message.text, turn, cid);
      } catch (e) {
        if ((e as Error).name === "AbortError") {
          // The server may still have finished the turn; resync instead of guessing.
          if (cid) void qc.invalidateQueries({ queryKey: ["ai", orgId, "conversation", cid] });
        } else if (turn === turnRef.current) setError(describe(e));
      } finally {
        setPendingText(null);
        settle(turn);
      }
    },
    [beginTurn, ensureConversation, prefs.language, pageEventId, applyTurn, speak, describe, settle, qc, orgId],
  );

  // ------------------------------------------------------------------ microphone

  const stopRecorder = useCallback(async () => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    setRecordStartedAt(null);
    levelRef.current = 0;
    if (rec?.active) await rec.cancel();
  }, []);

  const startPushToTalk = useCallback(async () => {
    const rec = new MicRecorder();
    try {
      await rec.start({ onLevel: (l) => (levelRef.current = l) });
    } catch (e) {
      setError(describe(e));
      return;
    }
    recorderRef.current = rec;
    setRecordStartedAt(Date.now());
    setError(null);
    setPhase("listening");
  }, [describe, setPhase]);

  const toggleMic = useCallback(async () => {
    if (!speechAvailable) {
      setError(tr("ai.voiceOff"));
      return;
    }
    if (handsFreeRef.current) {
      // In hands-free the mic is always on; the button only interrupts a reply.
      if (phaseRef.current === "speaking") stopSpeaking();
      return;
    }
    const p = phaseRef.current;
    if (p === "speaking") {
      stopSpeaking();
      return;
    }
    if (p === "thinking") return;
    if (p === "listening") {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setRecordStartedAt(null);
      levelRef.current = 0;
      const r = await rec?.stop();
      if (!r || r.ms < 600) {
        setPhase("idle");
        setError(tr("ai.err.tooShort"));
        return;
      }
      await sendVoice(r.wav);
      return;
    }
    await startPushToTalk();
  }, [speechAvailable, tr, stopSpeaking, setPhase, sendVoice, startPushToTalk]);

  const cancelRecording = useCallback(async () => {
    if (handsFreeRef.current) return;
    await stopRecorder();
    setPhase("idle");
  }, [stopRecorder, setPhase]);

  const setHandsFree = useCallback(
    async (on: boolean) => {
      if (on === handsFreeRef.current) return;
      await stopRecorder();
      playerRef.current?.stop();
      if (!on) {
        handsFreeRef.current = false;
        setHandsFreeState(false);
        setPhase("idle");
        return;
      }
      if (!speechAvailable) {
        setError(tr("ai.voiceOff"));
        return;
      }
      const rec = new MicRecorder();
      try {
        await rec.start({
          onLevel: (l) => (levelRef.current = l),
          onSpeechStart: () => {
            // Barge-in: the user talks over the reply → stop it at once.
            if (phaseRef.current === "speaking") {
              turnRef.current += 1;
              playerRef.current?.stop();
              setPhase("listening");
            }
          },
          onUtterance: (wav) => {
            if (phaseRef.current === "thinking") return;
            void sendVoice(wav);
          },
        });
      } catch (e) {
        setError(describe(e));
        return;
      }
      recorderRef.current = rec;
      handsFreeRef.current = true;
      setHandsFreeState(true);
      setError(null);
      setPhase("listening");
    },
    [stopRecorder, setPhase, speechAvailable, tr, sendVoice, describe],
  );

  // Release the microphone if the provider unmounts (logout).
  useEffect(
    () => () => {
      recorderRef.current?.cancel();
      playerRef.current?.stop();
      abortRef.current?.abort();
    },
    [],
  );

  // ------------------------------------------------------------------ conversations

  const newConversation = useCallback(() => {
    turnRef.current += 1;
    abortRef.current?.abort();
    playerRef.current?.stop();
    modeRef.current = "chat";
    setNextMode("chat");
    rememberConversation(null);
    setSettled({});
    setError(null);
    if (phaseRef.current !== "listening") setPhase(handsFreeRef.current ? "listening" : "idle");
  }, [rememberConversation, setPhase]);

  const loadConversation = useCallback(
    (id: string) => {
      turnRef.current += 1;
      playerRef.current?.stop();
      rememberConversation(id);
      setSettled({});
      setError(null);
    },
    [rememberConversation],
  );

  const startMode = useCallback(
    async (m: AiMode) => {
      if (m === mode && convRef.current) return;
      turnRef.current += 1;
      playerRef.current?.stop();
      modeRef.current = m;
      setNextMode(m);
      rememberConversation(null);
      setSettled({});
      setError(null);
      if (m === "review") {
        await sendText(REVIEW_STARTER[uiLang]);
      }
    },
    [mode, rememberConversation, sendText, uiLang],
  );

  // ------------------------------------------------------------------ drafts

  const withBusy = async <T,>(ids: string[], fn: () => Promise<T>): Promise<T | null> => {
    setBusy((b) => new Set([...b, ...ids]));
    try {
      return await fn();
    } catch (e) {
      setError(describe(e));
      return null;
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        ids.forEach((i) => n.delete(i));
        return n;
      });
    }
  };

  const refreshConversation = useCallback(() => {
    if (convRef.current) void qc.invalidateQueries({ queryKey: ["ai", orgId, "conversation", convRef.current] });
  }, [qc, orgId]);

  const confirm = async (ds: AiDraft[]) => {
    const r = await withBusy(
      ds.map((d) => d.id),
      () => api.ai.confirm(ds.map((d) => ({ id: d.id, version: d.version }))),
    );
    if (!r) return;
    setSettled((s) => {
      const n = { ...s };
      for (const d of r.drafts) n[d.id] = d;
      return n;
    });
    const failed = r.outcomes.filter((o) => !o.saved && o.status !== "already_saved");
    if (failed.length) {
      setError(failed.map((o) => tr(`ai.outcome.${o.status}` as AiKey) + (o.message ? ` — ${o.message}` : "")).join(" · "));
    }
    if (r.saved) void invalidate();
    refreshConversation();
  };

  const patchDraft = async (d: AiDraft, changes: Record<string, unknown>) => {
    const r = await withBusy([d.id], () => api.ai.patchDraft(d.id, d.version, changes));
    if (r) setSettled((s) => ({ ...s, [r.id]: r }));
    refreshConversation();
    return r;
  };

  const discardDraft = async (d: AiDraft) => {
    const r = await withBusy([d.id], () => api.ai.cancelDraft(d.id));
    if (r) setSettled((s) => ({ ...s, [r.id]: r }));
    refreshConversation();
  };

  const openDrafts = useMemo(() => conversation?.open_drafts ?? [], [conversation]);
  const latest = useCallback(
    (d: AiDraft): AiDraft => {
      const live = openDrafts.find((o) => o.id === d.id);
      const known = settled[d.id];
      const candidates = [d, live, known].filter(Boolean) as AiDraft[];
      // Prefer the highest version; for equal versions a settled status wins.
      return candidates.reduce((a, b) =>
        b.version > a.version || (b.version === a.version && b.status !== a.status && !["ready", "needs_info"].includes(b.status)) ? b : a,
      );
    },
    [openDrafts, settled],
  );

  const value: AssistantCtx = {
    open,
    setOpen,
    status,
    conversationId,
    conversation,
    mode,
    messages: conversation?.messages ?? [],
    pendingText,
    openDrafts,
    latest,
    phase,
    handsFree,
    setHandsFree: (on) => void setHandsFree(on),
    voiceReplies: prefs.voiceReplies,
    setVoiceReplies: (on) => {
      if (!on) stopSpeaking();
      savePrefs({ voiceReplies: on });
    },
    language: prefs.language,
    setLanguage: (l) => savePrefs({ language: l }),
    levelRef,
    recordStartedAt,
    error,
    clearError: () => setError(null),
    pageEventId,
    sendText,
    toggleMic,
    cancelRecording,
    stopSpeaking,
    startMode,
    newConversation,
    loadConversation,
    confirm,
    patchDraft,
    discardDraft,
    busyDrafts,
    speechAvailable,
  };
  return (
    <Ctx.Provider value={value}>
      <Suspense fallback={null}>
        <PageEventWatcher onChange={setPageEventId} />
      </Suspense>
      {children}
    </Ctx.Provider>
  );
}

export function useAssistant(): AssistantCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAssistant must be used inside <AssistantProvider>");
  return c;
}

export type { MicErrorCode };
