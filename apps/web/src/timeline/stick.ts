// Whether the timeline follows the end. Pure, so the rules have table tests (stick.test.ts):
//
// - It starts stuck to the end, and stays stuck while content grows (streaming text, a new item,
//   an image decoding): growth moves the end away without any scroll, and the view follows.
// - Only the user unsticks it: a wheel or key that scrolls up, or a drag of the scrollbar that lands
//   above the end. A scroll the browser or the virtualizer makes (clamping after content shrinks,
//   keeping an item in place while one above it is measured) never does.
// - So does asking for something further up (Show, in About this thread).
// - Reaching the end again, by any means, sticks it again; "Jump to latest" sticks it at once.

export interface StickState {
  stuck: boolean;
  /** A pointer is down on the scroller (dragging its scrollbar). */
  dragging: boolean;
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
  | { type: "leave" }
  | { type: "jump" };

/** How close to the end counts as at the end, in CSS px (a fraction of a line). */
export const END_SLOP = 24;

const UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);

export const initialStick: StickState = { stuck: true, dragging: false };

export const distanceFromEnd = (m: ScrollMetrics) => Math.max(0, m.height - m.client - m.top);

export function stick(state: StickState, event: StickEvent): StickState {
  switch (event.type) {
    case "jump":
      return { ...state, stuck: true };
    case "leave":
      return state.stuck ? { ...state, stuck: false } : state;
    case "wheel":
      return event.deltaY < 0 && state.stuck ? { ...state, stuck: false } : state;
    case "key":
      return UP_KEYS.has(event.key) && state.stuck ? { ...state, stuck: false } : state;
    case "pointer":
      return event.down === state.dragging ? state : { ...state, dragging: event.down };
    case "scroll": {
      const atEnd = distanceFromEnd(event.metrics) <= END_SLOP;
      if (atEnd) return state.stuck ? state : { ...state, stuck: true };
      // Away from the end: only a scrollbar drag upward is the user's doing. Wheel and keys already
      // unstuck it before their scroll arrived; anything else was layout, and the view follows.
      if (state.dragging && event.metrics.top < event.previousTop && state.stuck) {
        return { ...state, stuck: false };
      }
      return state;
    }
  }
}
