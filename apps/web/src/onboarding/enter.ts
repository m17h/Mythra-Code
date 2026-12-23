// The way out of the setup (motion.md › The first run). What it showed recedes, and the app comes in
// round the user: the sidebar from the left, the small mark on its way to New thread's big one, and the
// composer up into place, ready to type in from the first frame. The setup's background is the app's own
// canvas, so it's simply taken away once the app is there. Nothing waits for any of it to end.
import type { Frame } from "../frame/state.tsx";
import { readNumber, readToken } from "../theme/tokens.ts";

/** One long arrival, so slower than the app's own moves. All of it is over in 820 ms. */
const MARK_MS = 660;
const SIDEBAR = { delay: 80, duration: 580 };
const BAR = { delay: 300, duration: 300 };
/** New thread's parts under the mark, in order: the heading, the composer, the row under it. */
const PART = { delay: 280, step: 60, duration: 420 };
const RISE_PX = 28;

let stop: (() => void) | null = null;

/** Something else moves now (the sidebar's toggle, the setup opened again): what still runs is dropped. */
export function stopEntering() {
  stop?.();
  stop = null;
}

export function enterApp(
  frame: Pick<Frame, "root" | "sidebarEl" | "agentsEl">,
  cover: HTMLElement,
  /** The setup's mark: the big one on the welcome, else the small one in its corner. */
  mark: Element,
  /** Where the app goes meanwhile. */
  going: Promise<unknown>,
) {
  stopEntering();
  const app = frame.root.current;
  if (!app) return;
  const running: Animation[] = [];
  let copy: HTMLElement | undefined;
  let next = 0;
  const end = () => {
    window.cancelAnimationFrame(next);
    for (const a of running) a.cancel();
    copy?.remove();
  };
  stop = end;

  const play = (el: Element | null | undefined, from: Keyframe, o: KeyframeAnimationOptions) => {
    if (!el) return;
    const anim = el.animate([from, {}], { fill: "backwards", ...o });
    running.push(anim);
    return anim;
  };

  function land(root: HTMLElement) {
    const trip = readToken("ease-in-out");
    const out = readToken("ease-out");
    // Read, then write.
    const page = root.querySelector('[data-flip="new-thread"]');
    const logo = page?.querySelector<HTMLElement>(".mythra-logo");
    const to = logo?.getBoundingClientRect();
    const size = logo?.querySelector("button")?.getBoundingClientRect().width;
    const from = mark.getBoundingClientRect();

    cover.style.background = "none";
    if (logo && to && size && from.width) {
      copy = fly(root, logo, to);
      const x = from.left + from.width / 2 - (to.left + to.width / 2);
      const y = from.top + from.height / 2 - (to.top + to.height / 2);
      const start = { transform: `translate(${x}px, ${y}px) scale(${from.width / size})` };
      play(logo, { opacity: 0 }, { duration: MARK_MS, easing: "steps(1, end)" });
      const flight = play(copy, start, { duration: MARK_MS, easing: trip });
      if (flight)
        flight.onfinish = () => {
          // A page that has only just opened is still putting its mark together: it's whole already.
          for (const a of logo.getAnimations({ subtree: true }))
            if (a instanceof CSSTransition) a.finish();
          copy?.remove();
        };
      if (mark instanceof HTMLElement) mark.style.visibility = "hidden";
    } else {
      // Another page: the sidebar brings its own mark to the same corner.
      const gone = { duration: readNumber("dur-exit"), fill: "forwards" } as const;
      running.push(mark.animate([{}, { opacity: 0 }], gone));
    }

    const sidebar = frame.sidebarEl.current;
    if (sidebar?.dataset.state === "open")
      play(sidebar, { transform: "translateX(-100%)" }, { ...SIDEBAR, easing: trip });
    const fade = { ...BAR, easing: "linear" };
    play(root.querySelector("header[data-sidebar]"), { opacity: 0 }, fade);
    play(frame.agentsEl.current, { opacity: 0 }, fade);
    const parts = page ? [...page.children].slice(1) : [root.querySelector("main")];
    parts.forEach((el, i) => {
      const o = { delay: PART.delay + i * PART.step, duration: PART.duration };
      play(el, { transform: `translateY(${RISE_PX}px)` }, { ...o, easing: out });
      play(el, { opacity: 0 }, { ...o, duration: PART.duration * 0.7, easing: "linear" });
    });

    const field = page?.querySelector("textarea");
    const at = document.activeElement;
    if (!at || at === document.body || cover.contains(at)) field?.focus({ preventScroll: true });
  }

  // The page may still be loading, or Settings closing: the setup's background stays until they're done.
  const look = () => {
    if (stop !== end || !cover.isConnected) return;
    if (ready(app)) land(app);
    else next = window.requestAnimationFrame(look);
  };
  void going.then(look, look);
}

/** Nothing lies over the page, and New thread, if that's the page, has its composer or its welcome. */
function ready(app: HTMLElement): boolean {
  if (app.querySelector('[role="dialog"]:not([aria-modal])')) return false;
  if (!location.hash.startsWith("#/new")) return app.querySelector("main")?.firstChild != null;
  const page = app.querySelector('[data-flip="new-thread"]');
  return page !== null && !page.querySelector("[aria-busy]");
}

/** New thread's mark, over everything, where it will be. It moves in step with the real one. */
function fly(root: HTMLElement, logo: HTMLElement, at: DOMRect): HTMLElement {
  const copy = logo.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.querySelector("button")?.removeAttribute("data-scattered");
  Object.assign(copy.style, {
    position: "absolute",
    zIndex: "var(--z-layer)",
    boxSizing: "border-box",
    margin: "0",
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    pointerEvents: "none",
  });
  root.append(copy);
  const idle = (el: HTMLElement) =>
    el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation);
  const real = idle(logo);
  idle(copy).forEach((a, i) => {
    a.currentTime = real[i]?.currentTime ?? 0;
  });
  return copy;
}
