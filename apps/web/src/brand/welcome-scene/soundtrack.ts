import paperWaltz from "./paper-waltz.m4a?url";
import { plink } from "./plink.ts";
import { SETTLED_AT, STARTS_AT } from "./timeline.ts";

/** Paper Waltz includes the pencil, leaves and tools. Zero is the blank sheet. Only a watched
 * frame can start it, so a late decode or a window opening behind another can never play alone. */
export class Soundtrack {
  #context?: AudioContext;
  #buffer: AudioBuffer | undefined;
  #source: AudioBufferSourceNode | undefined;
  #origin = 0;
  #opened = false;
  #closed = false;
  #load = new AbortController();

  /** While the water waits: opening the computer's sound holds the page up for some 70 ms, which the
   *  press can't spare. It stays suspended, and nothing is loaded. */
  prepare() {
    if (this.#context || this.#closed) return;
    try {
      this.#context = new AudioContext();
      void this.#context.suspend().catch(() => {});
    } catch {
      this.dispose();
    }
  }

  /** The user's press: the browser lets it play from here on, and it's ready when the sheet is bare. */
  open() {
    if (this.#opened || this.#closed) return;
    this.#opened = true;
    this.prepare();
    void this.#open();
  }

  /** The click hitting the water, now. */
  splash() {
    if (this.#context && !this.#closed) plink(this.#context);
  }

  async #open() {
    const context = this.#context;
    if (!context) return;
    try {
      const { signal } = this.#load;
      // A browser can require a gesture even when the desktop shell doesn't (PLATFORM-098).
      if (context.state === "suspended") {
        const resume = () => void context.resume().catch(() => this.dispose());
        resume();
        for (const gesture of ["pointerdown", "click", "keydown"])
          window.addEventListener(gesture, resume, { once: true, signal });
      }
      const response = await fetch(paperWaltz, { signal });
      if (!response.ok) return this.dispose();
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      if (!this.#closed) this.#buffer = buffer;
    } catch {
      // No audio device, missing asset or unsupported codec: the scene still runs to the end.
      this.dispose();
    }
  }

  follow(seconds: number) {
    if (this.#closed) return;
    this.open();
    const context = this.#context;
    if (!context) return;
    const buffer = this.#buffer;
    if (!buffer || context.state !== "running") {
      if (seconds >= SETTLED_AT - STARTS_AT) this.dispose();
      return;
    }
    if (seconds >= buffer.duration) return this.dispose();
    // The player caps a long frame at 50 ms. Correct a real stall without seeking on frame jitter.
    const now = context.currentTime;
    if (this.#source && Math.abs(now - this.#origin - seconds) < 0.1) return;
    this.pause();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(0, seconds);
    this.#source = source;
    this.#origin = now - seconds;
  }

  pause() {
    this.#source?.stop();
    this.#source?.disconnect();
    this.#source = undefined;
  }

  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.pause();
    this.#load.abort();
    this.#buffer = undefined;
    void this.#context?.close().catch(() => {});
  }
}
