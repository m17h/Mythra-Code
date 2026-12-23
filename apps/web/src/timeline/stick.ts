// Whether the timeline follows its end. Pure, so the rules have table tests (stick.test.ts). Morgan's
// rule: what the agent writes never moves what you're looking at. So:
//
// - It opens stuck to the end, and what you send sticks it again. While stuck, the end stays in view
//   as the small things there come and go (your message, the run line, the live line), and while a
//   thread that just opened settles (an image decoding, a page drawing).
// - The agent's own words, visuals and images unstick it, before the first of them is laid out. The
//   view then stays exactly where it is, even at the end, and "Jump to latest" shows once there's
//   something below.
// - So does the user: a wheel or key that scrolls up, or a drag of the scrollbar that lands above the
//   end. A scroll the browser or the virtualizer makes (clamping after content shrinks, keeping an
//   item in place while one above it is measured) never does.
// - So does asking for something further up (Show, in About this thread).
// - Reaching the end again, by any means, sticks it again; "Jump to latest" sticks it at once. More
//   text unsticks it again: a jump goes to the latest, it doesn't follow it.

import type { Row } from "./rowTypes.ts";

export interface StickState {
  stuck: boolean;
  /** A pointer is down on the scroller (dragging its scrollbar). */
  dragging: boolean;
  /** There's something below the view. */
  below: boolean;
}

export interface ScrollMetrics {
  top: number;
  height: number;
  client: number;
}

export type StickEvent =
  | { type: "wheel"; deltaY: number }
  | { type: "key"; key: string }
  | { type: "pointer"; down: boolean }
  | { type: "scroll"; metrics: ScrollMetrics; previousTop: number }
  /** The content changed size, and the view stayed. */
  | { type: "grew"; metrics: ScrollMetrics }
  /** The agent wrote or showed something. */
  | { type: "agent" }
  /** The user asked to be somewhere else. */
  | { type: "leave" }
  | { type: "jump" };

/** How close to the end counts as at the end, in CSS px (a fraction of a line). */
const END_SLOP = 24;

const UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);

export const initialStick: StickState = { stuck: true, dragging: false, below: false };

const distanceFromEnd = (m: ScrollMetrics) => Math.max(0, m.height - m.client - m.top);
export const isAtEnd = (m: ScrollMetrics) => distanceFromEnd(m) <= END_SLOP;

export function stick(state: StickState, event: StickEvent): StickState {
  switch (event.type) {
    case "jump":
      return { ...state, stuck: true, below: false };
    case "grew": {
      const below = !state.stuck && distanceFromEnd(event.metrics) > END_SLOP;
      return below === state.below ? state : { ...state, below };
    }
    case "agent":
    case "leave":
      return state.stuck ? { ...state, stuck: false } : state;
    case "wheel":
      return event.deltaY < 0 && state.stuck ? { ...state, stuck: false } : state;
    case "key":
      return UP_KEYS.has(event.key) && state.stuck ? { ...state, stuck: false } : state;
    case "pointer":
      return event.down === state.dragging ? state : { ...state, dragging: event.down };
    case "scroll": {
      const atEnd = isAtEnd(event.metrics);
      if (atEnd)
        return state.stuck && !state.below ? state : { ...state, stuck: true, below: false };
      // Away from the end: only a scrollbar drag upward is the user's doing. Wheel and keys already
      // unstuck it before their scroll arrived; anything else was layout, and the view follows.
      const dragged = state.dragging && event.metrics.top < event.previousTop;
      const stuck = state.stuck && !dragged;
      const below = !stuck;
      return stuck === state.stuck && below === state.below ? state : { ...state, stuck, below };
    }
  }
}

/** The last thing the agent wrote or showed, and how much of it there is: it changes as that grows. */
export function lastWritten(rows: readonly Row[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row?.kind === "text") return `${row.key}:${row.item.text.length}`;
    if (row?.kind === "visual" || row?.kind === "image") return row.key;
  }
  return null;
}
