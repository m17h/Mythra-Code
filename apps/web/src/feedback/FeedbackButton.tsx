// The Feedback button (decisions/0017, 18): beside text selected in an agent's reply, once the
// selection is made. It sits at the end the pointer was let go, under the selection or over it, and
// never on it. Pressing it (Ctrl+Shift+F) attaches the passage to this thread's next message.
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { IS_MAC, matches } from "../ui/keys.ts";
import { usePresence } from "../ui/presence.ts";
import { useTaker } from "./composers.ts";
import styles from "./feedback.module.css";
import { type Picked, pick, rectsOf, refusePassage } from "./passage.ts";

const KEY = "Ctrl+Shift+F";
const GAP = 6;
const EDGE = 8;

export function FeedbackButton({
  threadId,
  view,
  scroller,
}: {
  threadId: string;
  /** The conversation: what the button is placed in. */
  view: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
}) {
  const served = useCapability("feedback");
  const taker = useTaker(threadId);
  const on = served && taker !== undefined;
  const [picked, setPicked] = useState<Picked | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { mounted, state } = usePresence(on && picked !== null);
  // What it's leaving from, while it fades.
  const last = useRef<Picked | null>(null);
  if (picked) last.current = picked;

  const give = () => {
    const root = view.current;
    // Read again: a reply that's still being written may have changed under the selection.
    const now = (root && pick(document.getSelection(), root)) ?? picked;
    if (!now || !taker || refusePassage(now.passage, taker.current.count)) return;
    document.getSelection()?.removeAllRanges();
    setPicked(null);
    taker.current.take(now.passage);
  };
  const live = useRef({ shown: false, give });
  live.current = { shown: on && picked !== null, give };

  useEffect(() => {
    if (!on) return;
    let pressed = false;
    let frame = 0;
    const read = () => {
      const root = view.current;
      // A thread stays mounted under a sub-agent pushed over it: nothing there is on screen.
      const here = root && !root.closest("[data-pushed]");
      setPicked(here ? pick(document.getSelection(), root) : null);
    };
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    };
    const down = (e: PointerEvent) => {
      pressed = !button.current?.contains(e.target as Node);
    };
    const up = () => {
      pressed = false;
      soon();
    };
    // While the pointer drags, the selection isn't made yet.
    const change = () => (pressed ? setPicked(null) : soon());
    const key = (e: KeyboardEvent) => {
      if (!live.current.shown) return;
      const gives = matches(e, KEY);
      if (!gives && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (!gives) setPicked(null);
      else if (!e.repeat) live.current.give();
    };
    document.addEventListener("selectionchange", change);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    document.addEventListener("keydown", key, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", change);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [on, view]);

  const place = useRef(() => {});
  place.current = () => {
    const el = button.current;
    const root = view.current;
    if (!el || !root || !last.current) return;
    const spot = placeBeside(last.current, root.getBoundingClientRect(), {
      width: el.offsetWidth,
      height: el.offsetHeight,
    });
    el.style.visibility = spot ? "" : "hidden";
    if (!spot) return;
    el.style.left = `${Math.round(spot.left)}px`;
    el.style.top = `${Math.round(spot.top)}px`;
    el.dataset.side = spot.side;
  };
  // On every render of the conversation too: a reply that grows above moves the selection.
  useLayoutEffect(() => place.current());
  useEffect(() => {
    const el = scroller.current;
    if (!mounted || !el) return;
    const move = () => place.current();
    el.addEventListener("scroll", move, { passive: true });
    window.addEventListener("resize", move);
    return () => {
      el.removeEventListener("scroll", move);
      window.removeEventListener("resize", move);
    };
  }, [mounted, scroller]);

  if (!mounted || !last.current) return null;
  const why = refusePassage(last.current.passage, taker?.current.count ?? 0);
  return (
    <Button
      ref={button}
      size="sm"
      icon="quote"
      className={styles.button}
      data-state={state}
      aria-disabled={why ? true : undefined}
      aria-keyshortcuts={IS_MAC ? "Meta+Shift+F" : "Control+Shift+F"}
      tip={why ?? "Quote it in your next message"}
      {...(why ? {} : { kbd: KEY })}
      // The press leaves the selection, and the focus, where they are.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={give}
    >
      Feedback
    </Button>
  );
}

/**
 * Where it goes, in the conversation's own coordinates: past the end the selection was dragged to,
 * or past the other end when there's no room there. A selection taller than the view gets it in the
 * margin beside the text. Null while the selection is scrolled out of sight.
 */
function placeBeside(
  { range, up }: Picked,
  view: DOMRect,
  { width, height }: { width: number; height: number },
): { left: number; top: number; side: "above" | "below" | "beside" } | null {
  const rects = rectsOf(range);
  const first = rects[0];
  const last = rects.at(-1);
  if (!first || !last) return null;
  const top = Math.min(...rects.map((r) => r.top)) - view.top;
  const bottom = Math.max(...rects.map((r) => r.bottom)) - view.top;
  if (bottom < 0 || top > view.height) return null;
  const within = (x: number) => Math.min(Math.max(EDGE, x), view.width - EDGE - width);
  const above = top - GAP - height;
  const below = bottom + GAP;
  const spots = {
    above: above < EDGE ? null : { left: within(first.left - view.left), top: above },
    below:
      below + height > view.height - EDGE
        ? null
        : { left: within(last.right - view.left - width / 2), top: below },
  };
  for (const side of up ? (["above", "below"] as const) : (["below", "above"] as const)) {
    const spot = spots[side];
    if (spot) return { ...spot, side };
  }
  const right = Math.max(...rects.map((r) => r.right)) - view.left;
  const atTop = EDGE + height;
  return {
    left: within(right + GAP),
    top: up ? atTop : view.height - EDGE - height,
    side: "beside",
  };
}
