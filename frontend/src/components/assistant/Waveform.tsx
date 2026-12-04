"use client";

import { useEffect, useRef } from "react";
import type { Phase } from "./AssistantProvider";

/**
 * Live bars. Listening: driven by the real microphone level. Speaking: a calm synthetic wave
 * (we don't analyse our own playback). Thinking: a travelling pulse. Idle: flat.
 * Drawn on a canvas with requestAnimationFrame, so level updates never re-render React.
 */
export function Waveform({
  phase,
  levelRef,
  bars = 28,
  className,
  color = "var(--brand)",
}: {
  phase: Phase;
  levelRef: React.RefObject<number>;
  bars?: number;
  className?: string;
  color?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const hist = useRef<number[]>(Array(bars).fill(0));

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const g = cv.getContext("2d");
    if (!g) return;
    let raf = 0;
    const style = getComputedStyle(cv);
    const fill = color.startsWith("var(") ? style.getPropertyValue(color.slice(4, -1)).trim() || "#3b4bdf" : color;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const draw = (ts: number) => {
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (cv.width !== w * dpr || cv.height !== h * dpr) {
        cv.width = w * dpr;
        cv.height = h * dpr;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const n = hist.current.length;
      const t = ts / 1000;
      if (phase === "listening") {
        // Perceptual scaling: quiet speech still moves the bars.
        const lv = Math.min(1, Math.sqrt(levelRef.current ?? 0) * 3.2);
        hist.current.push(lv);
        hist.current.shift();
      } else {
        hist.current = hist.current.map((v) => v * 0.85);
      }
      const gap = 3;
      const bw = Math.max(2, (w - gap * (n - 1)) / n);
      g.fillStyle = fill;
      for (let i = 0; i < n; i++) {
        let v: number;
        if (phase === "listening") v = hist.current[i];
        else if (phase === "speaking") v = reduce ? 0.35 : 0.25 + 0.45 * Math.abs(Math.sin(t * 5 + i * 0.55) * Math.sin(t * 1.7 + i * 0.21));
        else if (phase === "thinking") v = reduce ? 0.15 : 0.08 + 0.5 * Math.max(0, Math.cos((i / n) * Math.PI * 2 - t * 5)) ** 6;
        else v = hist.current[i];
        const bh = Math.max(3, v * h);
        const x = i * (bw + gap);
        g.globalAlpha = phase === "idle" ? 0.35 : 0.95;
        const r = Math.min(bw / 2, 3);
        g.beginPath();
        g.roundRect(x, (h - bh) / 2, bw, bh, r);
        g.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [phase, levelRef, color]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
