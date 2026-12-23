// The conversation's scrollbar shows while you scroll and for two seconds after, and while the pointer
// is on it; then it fades (timeline.module.css). It's the browser's own, so dragging it, clicking its
// track, the wheel and the keys all work as ever. A scroll only notes the time, and one timer at most
// waits for it to end: nothing runs per frame.
const LINGER_MS = 2_000;
const SHOWN = "data-scrollbar";

export class ScrollbarFade {
  readonly #el: HTMLElement;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #last = 0;
  #held = false;

  constructor(el: HTMLElement) {
    this.#el = el;
  }

  /** The user scrolled. */
  scrolled(): void {
    this.#last = performance.now();
    if (this.#timer !== undefined) return;
    this.#el.setAttribute(SHOWN, "");
    this.#wait(LINGER_MS);
  }

  /** The pointer is over the scroller itself: on its scrollbar, or in the space beside the text. */
  pointer(x: number | null): void {
    const el = this.#el;
    const right = x === null ? 0 : el.getBoundingClientRect().right;
    // There's a gutter as wide as the scrollbar on the left too (scrollbar-gutter).
    const on = x !== null && x >= right - (el.offsetWidth - el.clientWidth) / 2 && x <= right;
    if (on === this.#held) return;
    this.#held = on;
    this.scrolled();
  }

  stop(): void {
    clearTimeout(this.#timer);
  }

  #wait(ms: number): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#held) return; // the pointer leaving starts it again
      const left = this.#last + LINGER_MS - performance.now();
      if (left > 0) this.#wait(left);
      else this.#el.removeAttribute(SHOWN);
    }, ms);
  }
}
