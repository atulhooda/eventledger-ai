"use client";

import { encodeWav } from "./wav";

/**
 * Microphone capture → 16 kHz mono 16-bit WAV, which is what Sarvam STT expects.
 *
 * - Browser echo cancellation, noise suppression and gain control are requested, so the
 *   assistant's own voice from the speakers is largely removed before it reaches us.
 * - `onLevel` gets an RMS level (0..1) ~20×/s for the waveform and voice-activity detection.
 * - Push-to-talk: start() … stop() returns the whole recording.
 * - Continuous: start({ vad }) emits one WAV per detected utterance through `onUtterance`.
 */

export type MicErrorCode = "permission_denied" | "no_microphone" | "insecure_context" | "unsupported" | "busy";

export class MicError extends Error {
  constructor(
    public code: MicErrorCode,
    message: string,
  ) {
    super(message);
  }
}


export interface VadOptions {
  /** Silence after speech that ends a turn. */
  endSilenceMs: number;
  /** Shorter sounds are ignored (coughs, clicks). */
  minSpeechMs: number;
  /** Audio kept from just before speech started, so the first syllable isn't cut. */
  preRollMs: number;
  /** A turn is cut here even without a pause. */
  maxUtteranceMs: number;
}

export const DEFAULT_VAD: VadOptions = {
  endSilenceMs: 1100,
  minSpeechMs: 350,
  preRollMs: 350,
  maxUtteranceMs: 60_000,
};

type Gate = "open" | "closed" | "barge";

export interface StartOptions {
  onLevel?: (rms: number) => void;
  /** Continuous mode: called with each utterance as WAV. */
  onUtterance?: (wav: Blob, ms: number) => void;
  /** Continuous mode: called when speech starts (used for barge-in). */
  onSpeechStart?: () => void;
  vad?: VadOptions;
}

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("engageo-tap", Tap);
`;

export function micSupported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== "undefined";
}

export class MicRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private rate = 48_000;
  private opts: StartOptions = {};
  private lastLevelAt = 0;
  // VAD state
  private noiseFloor = 0.004;
  private speaking = false;
  private speechMs = 0;
  private silenceMs = 0;
  private utterance: Float32Array[] = [];
  private preRoll: Float32Array[] = [];
  private gate: Gate = "open";

  get active(): boolean {
    return this.ctx !== null;
  }

  /**
   * "open": listen normally. "closed": ignore all audio (assistant is thinking).
   * "barge": assistant is speaking — only clearly louder speech counts, which interrupts it.
   */
  setGate(g: Gate) {
    if (g !== this.gate) {
      this.gate = g;
      this.resetVad();
    }
  }

  async start(opts: StartOptions = {}): Promise<void> {
    if (this.ctx) throw new MicError("busy", "The microphone is already in use.");
    if (typeof window !== "undefined" && !window.isSecureContext) {
      throw new MicError("insecure_context", "The microphone needs a secure (https) connection.");
    }
    if (!micSupported()) throw new MicError("unsupported", "This browser cannot record audio.");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      const name = (e as DOMException).name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        throw new MicError("permission_denied", "Microphone permission was denied.");
      }
      if (name === "NotFoundError" || name === "OverconstrainedError") {
        throw new MicError("no_microphone", "No microphone was found.");
      }
      if (name === "NotReadableError") throw new MicError("busy", "Another app is using the microphone.");
      throw new MicError("unsupported", (e as Error).message || "Could not start the microphone.");
    }
    this.opts = opts;
    this.chunks = [];
    this.resetVad();
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.rate = ctx.sampleRate;
    this.source = ctx.createMediaStreamSource(this.stream);
    const onFrame = (f: Float32Array) => this.frame(f);
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(ctx, "engageo-tap");
      node.port.onmessage = (e: MessageEvent<Float32Array>) => onFrame(e.data);
      this.node = node;
    } catch {
      // Older browsers: ScriptProcessor is deprecated but still widely available.
      const sp = ctx.createScriptProcessor(4096, 1, 1);
      sp.onaudioprocess = (e) => onFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
      this.node = sp;
    }
    this.source.connect(this.node);
    // A muted sink keeps the graph pulling audio without playing the mic back.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(ctx.destination);
    if (ctx.state === "suspended") await ctx.resume();
  }

  /** Ends capture. Returns the whole recording (push-to-talk) as WAV, or null if empty. */
  async stop(): Promise<{ wav: Blob; ms: number } | null> {
    const chunks = this.chunks;
    const rate = this.rate;
    await this.teardown();
    const total = chunks.reduce((n, c) => n + c.length, 0);
    if (total === 0) return null;
    return { wav: encodeWav(concat(chunks, total), rate), ms: Math.round((total / rate) * 1000) };
  }

  /** Discards everything without producing audio. */
  async cancel(): Promise<void> {
    await this.teardown();
  }

  private async teardown() {
    this.node?.disconnect();
    this.source?.disconnect();
    if (this.node && "port" in this.node) this.node.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    const ctx = this.ctx;
    this.ctx = null;
    this.node = null;
    this.source = null;
    this.stream = null;
    this.chunks = [];
    this.resetVad();
    if (ctx && ctx.state !== "closed") await ctx.close().catch(() => undefined);
  }

  private resetVad() {
    this.speaking = false;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.utterance = [];
    this.preRoll = [];
  }

  private frame(f: Float32Array) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
    const rms = Math.sqrt(sum / f.length);
    const now = performance.now();
    if (now - this.lastLevelAt > 45) {
      this.lastLevelAt = now;
      this.opts.onLevel?.(rms);
    }
    if (!this.opts.onUtterance) {
      this.chunks.push(f);
      return;
    }
    this.vad(f, rms);
  }

  private vad(f: Float32Array, rms: number) {
    const v = this.opts.vad ?? DEFAULT_VAD;
    const ms = (f.length / this.rate) * 1000;
    if (this.gate === "closed") return;
    // Track the background level only while nobody is talking.
    if (!this.speaking) this.noiseFloor = this.noiseFloor * 0.97 + Math.min(rms, 0.05) * 0.03;
    // While the assistant talks, demand a much louder signal so residual echo can't trigger a turn.
    const threshold = Math.max(this.gate === "barge" ? 0.06 : 0.018, this.noiseFloor * (this.gate === "barge" ? 6 : 3));
    const loud = rms > threshold;

    if (!this.speaking) {
      this.preRoll.push(f);
      let kept = this.preRoll.reduce((n, c) => n + c.length, 0);
      while (kept > (v.preRollMs / 1000) * this.rate && this.preRoll.length > 1) {
        kept -= this.preRoll.shift()!.length;
      }
      this.speechMs = loud ? this.speechMs + ms : Math.max(0, this.speechMs - ms);
      if (this.speechMs >= Math.min(v.minSpeechMs, this.gate === "barge" ? 250 : v.minSpeechMs)) {
        this.speaking = true;
        this.silenceMs = 0;
        this.utterance = [...this.preRoll];
        this.preRoll = [];
        this.opts.onSpeechStart?.();
      }
      return;
    }
    this.utterance.push(f);
    this.silenceMs = loud ? 0 : this.silenceMs + ms;
    const len = this.utterance.reduce((n, c) => n + c.length, 0);
    const lenMs = (len / this.rate) * 1000;
    if (this.silenceMs >= v.endSilenceMs || lenMs >= v.maxUtteranceMs) {
      const audio = concat(this.utterance, len);
      this.resetVad();
      if (lenMs - this.silenceMs >= v.minSpeechMs) this.opts.onUtterance?.(encodeWav(audio, this.rate), Math.round(lenMs));
    }
  }
}

function concat(chunks: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
