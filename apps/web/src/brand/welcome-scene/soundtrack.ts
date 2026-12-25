import paperWaltz from "./paper-waltz.m4a?url";
import { SETTLED_AT, STARTS_AT } from "./timeline.ts";
import waterDrop from "./water-drop.m4a?url";

/** Paper Waltz includes the pencil, leaves and tools. Zero is the blank sheet. Only a watched
 * frame can start it, so a late decode or a window opening behind another can never play alone. */
export class Soundtrack {
  #context?: AudioContext;
  #drop: AudioBuffer | undefined;
  #buffer: AudioBuffer | undefined;
  #source: AudioBufferSourceNode | undefined;
  #origin = 0;
  #opened = false;
  #closed = false;
  #load = new AbortController();

  /** While the water waits: opening the computer's sound holds the page up for some 70 ms, which the
   *  press can't spare. Decode only the drop while the context is suspended. */
  prepare(withDrop = false) {
    if (this.#context || this.#closed) return;
    try {
      this.#context = new AudioContext();
      void this.#context.suspend().catch(() => {});
      if (withDrop) void this.#prepareDrop(this.#context);
    } catch {
      this.dispose();
    }
  }

  async #prepareDrop(context: AudioContext) {
    try {
      const response = await fetch(waterDrop, { signal: this.#load.signal });
      if (!response.ok) return;
      const drop = await context.decodeAudioData(await response.arrayBuffer());
      if (!this.#closed && !this.#opened) this.#drop = drop;
    } catch {
      // A missing drop must never cost the sketch its music.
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
    // A press that beats decoding gets the rings alone. Never play a late impact.
    if (!this.#context || !this.#drop || this.#closed) return;
    const source = this.#context.createBufferSource();
    source.buffer = this.#drop;
    this.#drop = undefined;
    source.connect(this.#context.destination);
    source.start();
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
    this.#drop = undefined;
    this.#buffer = undefined;
    void this.#context?.close().catch(() => {});
  }
}
