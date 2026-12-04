"use client";

/** Plays one reply at a time. stop() cuts playback immediately (stop button or barge-in). */
export class ReplyPlayer {
  private audio: HTMLAudioElement | null = null;
  private url: string | null = null;
  private settle: ((completed: boolean) => void) | null = null;

  get playing(): boolean {
    return this.audio !== null;
  }

  /** Resolves true when playback finished, false when it was stopped or failed. */
  play(blob: Blob): Promise<boolean> {
    this.stop();
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      this.audio = a;
      this.url = url;
      this.settle = resolve;
      a.onended = () => this.finish(true);
      a.onerror = () => this.finish(false);
      a.play().catch(() => this.finish(false)); // autoplay blocked etc.
    });
  }

  stop() {
    if (this.audio) {
      this.audio.pause();
      this.audio.src = "";
    }
    this.finish(false);
  }

  private finish(completed: boolean) {
    if (this.url) URL.revokeObjectURL(this.url);
    this.audio = null;
    this.url = null;
    const s = this.settle;
    this.settle = null;
    s?.(completed);
  }
}
