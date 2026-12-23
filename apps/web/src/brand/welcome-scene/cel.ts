import { FILM, HELD, MOVES_AT, WAKES_AT } from "./timeline.ts";

/**
 * The drawn flower comes alive as in an old animated film: it dances on its stem, one held drawing
 * after another. The real flower takes the same dance over in the middle of a swing, now in every
 * frame, and lets it run out as the bunch grows up round it.
 */
export interface Pose {
  /** How far its head is to the right in the picture, and up, in the scene's own units. */
  sway: number;
  bob: number;
  /** Radians the petals are folded up, and how much more on the side it's moving away from. */
  fold: number;
  drag: number;
  /** Radians each leaf is lifted. */
  leaves: readonly [number, number];
}
export const REST: Pose = { sway: 0, bob: 0, fold: 0, drag: 0, leaves: [0, 0] };

/** How far the flower leans over for how far its head has gone. */
export const LEANS = 2.4;

/** Seconds from one side to the other and back. */
const SWING = 1.06;
/** The dance has run out by here, before the bunch opens. */
const STILL_AT = -0.1;
const ease = (v: number) => {
  const k = Math.min(1, Math.max(0, v));
  return k * k * (3 - 2 * k);
};

/** The flower's pose at a moment: smooth, and nothing before the film or after the dance. */
export function poseAt(t: number): Pose {
  if (t <= MOVES_AT || t >= STILL_AT) return REST;
  const x = t - MOVES_AT;
  const much = ease(x / 0.55) * (1 - ease((t - WAKES_AT - 0.1) / (STILL_AT - WAKES_AT - 0.1)));
  const turn = (x / SWING) * Math.PI * 2;
  // It winds up to the left first, dips at the end of each swing, and what hangs on it follows late.
  return {
    sway: -0.13 * much * Math.sin(turn),
    bob: -0.05 * much * Math.sin(turn) ** 2,
    fold: 0.24 * much * Math.sin(turn * 2 - 0.5),
    drag: 0.3 * much * Math.cos(turn - 0.5),
    leaves: [0.42 * much * Math.sin(turn - 0.8), -0.42 * much * Math.sin(turn - 0.8)],
  };
}

/** Drawn again in the last pose, so its lines go on shimmering on the flower as it turns real. */
const AGAIN = 2;
const STARTS: number[] = [];
HELD.reduce((from, n) => {
  STARTS.push(from);
  return from + n / FILM;
}, MOVES_AT);
// The last is the pose it wakes in, a drawing's length early, so the real flower fits its lines.
export const POSES: readonly Pose[] = [
  ...STARTS.map((_, i) => poseAt(STARTS[i + 1] ?? WAKES_AT)),
  ...Array.from({ length: AGAIN }, () => poseAt(WAKES_AT)),
];

/** Which drawing of the film shows at a moment; -1 while it's still the one the pencils made. */
export function cel(t: number): number {
  if (t < MOVES_AT) return -1;
  const last = STARTS.length - 1;
  if (t < WAKES_AT)
    return Math.max(
      0,
      STARTS.findLastIndex((from) => from <= t),
    );
  return last + (Math.floor(((t - WAKES_AT) * FILM) / 3 + 1e-6) % (AGAIN + 1));
}
