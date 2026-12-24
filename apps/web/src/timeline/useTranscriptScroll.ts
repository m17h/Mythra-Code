// The conversation's scrolling, all of it: the virtualizer (TanStack Virtual), whether the view follows
// the end (stick.ts), "Jump to latest", older pages as the top nears, and the scrollbar that fades
// (scrollbar.ts). At the end, useTranscriptWindow.ts lets go of old messages. Timeline.tsx only draws
// what it's given.
//
// Exactly one thing decides whether the end is followed: `stuck`. The browser's own scroll anchoring is
// off (timeline.module.css), and the virtualizer, which would follow the end by itself whenever the view
// is at it, is told it's never at the end unless `stuck`. What it still does is keep the reading
// position when something above the view changes height or older rows load.
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import type { Item, Row } from "./rows.ts";
import { ScrollbarFade } from "./scrollbar.ts";
import { sent } from "./sent.ts";
import {
  initialStick,
  isAtEnd,
  lastWritten,
  type ScrollMetrics,
  type StickEvent,
  stick,
} from "./stick.ts";
import { useKeepSelected } from "./useKeepSelected.ts";
import { useTranscriptWindow } from "./useTranscriptWindow.ts";

/** Column padding (screens.md: the column starts 32 px under the toolbar), and the older control. */
export const PAD_TOP = 32;
const PAD_END = 24;
const OLDER_H = 44;
/** Start loading the previous page this far from the top. */
const OLDER_AT = 800;
/** The virtualizer counts as at the end this close to it; below zero is never. */
const AT_END_PX = 1;
const NEVER = -1;

const ESTIMATE: Record<Row["kind"] | "live", number> = {
  user: 72,
  run: 34,
  text: 140,
  visual: 260,
  updated: 36,
  image: 320,
  notice: 36,
  request: 36,
  report: 36,
  agents: 64,
  native: 36,
  launched: 36,
  ended: 40,
  unknown: 36,
  live: 36,
};

const metricsOf = (el: HTMLElement): ScrollMetrics => ({
  top: el.scrollTop,
  height: el.scrollHeight,
  client: el.clientHeight,
});

export function useTranscriptScroll({
  scroller,
  threadId,
  items,
  rows,
  keyAt,
  live,
  hasMore,
  older,
  trim,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  threadId: string;
  items: readonly Item[];
  rows: readonly Row[];
  keyAt: (index: number) => string;
  /** The live line's words, or null without one: it's the row after the last. */
  live: string | null;
  hasMore: boolean;
  /** Loads the previous page; null while it can't. */
  older: (() => void) | null;
  /** Lets go of all but the newest `keep` items. */
  trim: (keep: number) => void;
}) {
  // The state lives in a ref for the handlers; React only needs to know these two.
  const state = useRef(initialStick);
  const [stuck, setStuck] = useState(true);
  const [below, setBelow] = useState(false);
  // Room past the end for the agents at work, which lie over the bottom of the view. What they need now,
  // and what the list has: that never shrinks under what you're looking at.
  const needed = useRef(0);
  const [room, setRoom] = useState(0);
  const lastTop = useRef(0);
  const bar = useRef<ScrollbarFade>(undefined);
  const dispatch = (e: StickEvent) => {
    const next = stick(state.current, e);
    state.current = next;
    setStuck(next.stuck);
    setBelow(next.below);
  };

  const count = rows.length + (live === null ? 0 : 1);
  const list = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => ESTIMATE[rows[i]?.kind ?? "live"],
    getItemKey: keyAt,
    paddingStart: PAD_TOP + (hasMore ? OLDER_H : 0),
    paddingEnd: PAD_END + room,
    anchorTo: "end",
    scrollEndThreshold: stuck ? AT_END_PX : NEVER,
    overscan: 6,
    rangeExtractor: useKeepSelected(scroller, keyAt),
    initialOffset: () => Number.MAX_SAFE_INTEGER,
  });
  const total = list.getTotalSize();
  const { settle } = useTranscriptWindow({
    scroller,
    threadId,
    items,
    rows,
    list,
    stuck,
    atEnd: () => {
      const el = scroller.current;
      return !!el && state.current.stuck && isAtEnd(metricsOf(el));
    },
    above: OLDER_AT,
    trim,
  });

  const toEnd = () => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // The scroll event it causes isn't the user's, and doesn't show the scrollbar.
    lastTop.current = el.scrollTop;
  };

  /**
   * The agents at work take `px` at the bottom of the view, or give it back. Their coming and going moves
   * nothing, as with what an agent writes. `opened`: they were there when the thread opened, at its end.
   */
  const takeRoom = (px: number, opened: boolean) => {
    needed.current = px;
    if (px <= room) return;
    if (!opened) dispatch({ type: "agent" });
    setRoom(px);
  };

  // The agent wrote something: let go of the end now, before it's measured. Setting state here draws
  // again before the browser lays it out, so the virtualizer has let go too when it grows. In the
  // commit that brings the user's own message, the message comes into view first.
  const seen = useRef<{ rows: readonly Row[]; written: string | null }>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new rows can bring new words
  useLayoutEffect(() => {
    const was = seen.current;
    if (was && was.rows !== rows && mine(rows) !== mine(was.rows)) {
      seen.current = { rows, written: was.written };
      return;
    }
    const written = lastWritten(rows);
    seen.current = { rows, written };
    if (was && written !== was.written) dispatch({ type: "agent" });
  }, [rows]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-runs whenever the content grows or changes
  useLayoutEffect(() => {
    const now = state.current;
    if (now.stuck) return toEnd();
    // From kept numbers: reading the page's would lay it out one more time for every flush of text.
    const metrics = { top: lastTop.current, height: total, client: list.scrollRect?.height ?? 0 };
    dispatch({ type: "grew", metrics });
  }, [total, rows, live]);

  // A smaller view (the drawer opening, the window shrinking) changes no content, so the effect
  // above doesn't run and the browser keeps the top in place: keep the end in view if it was.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    bar.current = new ScrollbarFade(el);
    if (typeof ResizeObserver === "undefined") return () => bar.current?.stop();
    const ro = new ResizeObserver(() => {
      if (state.current.stuck || !state.current.below) el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
    });
    ro.observe(el);
    return () => {
      bar.current?.stop();
      ro.disconnect();
    };
  }, [scroller]);
  useEffect(() => {
    const up = () => dispatch({ type: "pointer", down: false });
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  });

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const metrics = metricsOf(el);
    if (Math.abs(metrics.top - lastTop.current) >= 1) bar.current?.scrolled();
    dispatch({ type: "scroll", metrics, previousTop: lastTop.current });
    lastTop.current = metrics.top;
    if (metrics.top < OLDER_AT) older?.();
    // Scrolled above it: spare room can go without moving anything.
    const spare = room - needed.current;
    if (spare > 0 && metrics.height - metrics.client - metrics.top >= spare)
      setRoom(needed.current);
    if (state.current.stuck) settle();
  };

  const jump = () => {
    dispatch({ type: "jump" });
    setRoom(needed.current);
    if (count) list.scrollToIndex(count - 1, { align: "end" });
    requestAnimationFrame(() => {
      if (state.current.stuck) toEnd();
    });
  };
  const latestJump = useRef(jump);
  latestJump.current = jump;
  useEffect(
    () =>
      sent.subscribe(() => {
        if (sent.get()?.threadId === threadId) latestJump.current();
      }),
    [threadId],
  );

  return {
    list,
    total,
    count,
    /** The end is in view, so what takes room around the conversation keeps it there. */
    atEnd: stuck || !below,
    jump,
    takeRoom,
    /** Stop following the end: the user asked to be somewhere else. */
    leave: () => {
      dispatch({ type: "leave" });
      // Nothing to scroll in a short thread: then it's still at the end, and follows it again.
      requestAnimationFrame(onScroll);
    },
    scrollTo: (i: number) => list.scrollToIndex(i, { align: "center" }),
    handlers: {
      onScroll,
      onWheel: (e: WheelEvent) => dispatch({ type: "wheel", deltaY: e.deltaY }),
      onKeyDown: (e: KeyboardEvent) => dispatch({ type: "key", key: e.key }),
      onPointerDown: (e: PointerEvent) => {
        // Only a press on the scroller itself (its scrollbar), not on a row's buttons.
        if (e.target === e.currentTarget) dispatch({ type: "pointer", down: true });
      },
      onPointerMove: (e: PointerEvent) =>
        bar.current?.pointer(e.target === e.currentTarget ? e.clientX : null),
      onPointerLeave: () => bar.current?.pointer(null),
    },
  };
}

/** The user's own last message, by key. */
function mine(rows: readonly Row[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]?.kind === "user") return rows[i]?.key;
  return undefined;
}
