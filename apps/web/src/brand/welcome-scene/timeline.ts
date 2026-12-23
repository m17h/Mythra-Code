/** The scene's score: where every front and the camera are at a second. Pure, so any moment can be drawn. */
export const SETTLED_AT = 13.4;
/** The clock starts below zero: a flower is drawn first, and wakes as one of the bunch by 0 (opening.ts). */
export const STARTS_AT = -8;
/** The drawing's own times: each pencil's first and last touch. */
export const DRAWN = {
  graphite: [-7.6, -5.4],
  coral: [-5.32, -4.48],
  green: [-4.85, -4.1],
  wine: [-4.4, -3.92],
} as const;
export const WAKES_AT = -1.9;
/** The gust that blows the leaves off the grass: when it reaches the mark, and how long it takes over it. */
export const GUST_AT = 7.1;
export const GUST_CROSSES = 1;
/** The last leaf is off the screen. */
export const LEAVES_GONE_AT = 9.35;
/** How much longer the leaves take than they once did: all that comes after them is this much later. */
const BLOWN = 1.4;
/** Coloured in, it moves as an old animated film does, one drawing after another up to when it wakes:
 *  how long each is held, in the film's 24ths of a second. Threes, and twos where it swings fastest. */
export const HELD = [3, 3, 2, 2, 2, 3, 3, 2, 2, 2, 3, 3, 2, 2, 2, 2, 3] as const;
export const FILM = 24;
export const MOVES_AT = WAKES_AT - HELD.reduce<number>((sum, n) => sum + n, 0) / FILM;

const clamp = (v: number) => Math.min(1, Math.max(0, v));
/** 0 before `from`, 1 after `to`, straight between: the shaders ease each thing on its own. */
const over = (t: number, from: number, to: number) => clamp((t - from) / (to - from));
const smooth = (v: number) => v * v * v * (v * (v * 6 - 15) + 10);

export interface Score {
  bloom: number;
  stems: number;
  gather: number;
  /** The flowers have landed: their shade on the ground. */
  settled: number;
  flowersOut: number;
  leavesIn: number;
  grassIn: number;
  /** The gust going over: the grass the leaves held down springs up behind it. */
  gust: number;
  grassOut: number;
  board: number;
  parts: number;
  partsOut: number;
  blueprint: number;
  glyphs: number;
  tools: number;
  arc: number;
  enamel: number;
  garland: number;
  /** The paper, going as the flower drawn on it turns real, from its heart outwards. */
  sketch: number;
  alive: number;
  /** The light on the ground, and the wind: a sheet of paper has neither. */
  light: number;
  air: number;
  /** The rest of the bunch's stems coming up round it, while its leaves go down to theirs. */
  sprout: number;
  leafy: number;
  slide: number;
}

export function score(t: number): Score {
  const later = t - BLOWN;
  // It opens faster before 0 and meets the pace it goes on at.
  const opened = (from: number) => {
    const u = over(t, from, 0);
    const pace = -0.322 * from;
    return u * (0.84 - pace + (pace - 0.42) * u);
  };
  const bloom = 0.42 + 0.58 * over(t, 0, 1.8);
  return {
    bloom: t < 0 ? opened(-1.15) : bloom,
    leafy: t < 0 ? opened(-0.85) : bloom,
    stems: over(t, 2.7, 3.9),
    gather: over(t, 2.6, 4.9),
    settled: over(t, 4.1, 5),
    flowersOut: over(t, 5.35, 6.35),
    leavesIn: over(t, 5.1, 6.2),
    // It grows under the leaves, unseen.
    grassIn: over(t, 6.15, 6.85),
    gust: over(t, GUST_AT, GUST_AT + GUST_CROSSES + 0.6),
    grassOut: over(later, 8.05, 8.85),
    board: over(later, 7.95, 8.8),
    parts: over(later, 8.15, 9.15),
    partsOut: over(later, 9.45, 10),
    blueprint: over(later, 9.5, 10.15),
    glyphs: over(later, 9.65, 10.4),
    tools: over(later, 9.45, 10.2) * (1 - smooth(over(later, 10.7, 11.35))),
    arc: smooth(over(later, 9.95, 10.75)),
    enamel: over(later, 10.7, 11.5),
    garland: over(later, 10.95, 12),
    sketch: 1 - over(t, WAKES_AT, WAKES_AT + 0.25),
    alive: over(t, WAKES_AT, -1),
    light: smooth(over(t, -1.6, -0.2)),
    air: smooth(over(t, -1.6, 0)),
    sprout: over(t, -1.4, 0),
    slide: smooth(over(t, -1, 0)),
  };
}

export interface View {
  /** Degrees above the ground (90 looks straight down) and round to the right. */
  height: number;
  turn: number;
  /** How much of the picture's height the mark would fill, seen from above. */
  fill: number;
  /** What it looks at, above the ground, and how far up the picture that sits (-1..1). */
  target: number;
  shift: number;
  /** Where beside the bunch's middle it looks. */
  x: number;
  z: number;
}

type Key = readonly [at: number, view: Omit<View, "x" | "z">];
const KEYS: readonly Key[] = [
  [0, { height: 7, turn: -24, fill: 1.5, target: 1.45, shift: -0.05 }],
  [2.2, { height: 21, turn: -6, fill: 1.12, target: 1.15, shift: -0.03 }],
  [4.5, { height: 89.5, turn: 0, fill: 0.76, target: 0, shift: 0 }],
  [5.6, { height: 88, turn: 0, fill: 0.78, target: 0, shift: 0 }],
  [6.5, { height: 74, turn: 6, fill: 0.84, target: 0, shift: 0 }],
  [7.8 + BLOWN, { height: 57, turn: 9, fill: 0.9, target: 0, shift: 0 }],
  [9.1 + BLOWN, { height: 60, turn: -9, fill: 0.92, target: 0, shift: 0 }],
  [10.4 + BLOWN, { height: 74, turn: -4, fill: 0.7, target: 0, shift: 0.02 }],
  [SETTLED_AT, { height: 85, turn: 0, fill: 0.54, target: 0, shift: 0.16 }],
];
const PARTS = ["height", "turn", "fill", "target", "shift"] as const;

/** Over the sheet of paper, where the one flower stands (hero.ts). */
export const OVER_PAPER: View = {
  height: 50,
  turn: -34,
  fill: 5.5,
  target: 2.2,
  shift: 0,
  x: 0.19,
  z: 0.25,
};

/** One unbroken move through the keys (a monotone spline: it never overshoots a key). */
export function camera(t: number): View {
  const last = KEYS.length - 1;
  const key = (k: number) => KEYS[Math.min(last, Math.max(0, k))] as Key;
  const view: View = { ...key(last)[1], x: 0, z: 0 };
  if (t < 0) {
    // From the paper back and down to where the bunch is first seen.
    const k = smooth(over(t, -1.77, -0.12));
    const [a, b] = [OVER_PAPER, key(0)[1]];
    for (const part of PARTS) view[part] = a[part] + (b[part] - a[part]) * k;
    view.fill = a.fill * (b.fill / a.fill) ** k;
    view.x = a.x * (1 - k);
    view.z = a.z * (1 - k);
    return view;
  }
  if (t >= SETTLED_AT) {
    // Settled, it floats: a slow, small lean that lets the light and the depth show.
    const s = t - SETTLED_AT;
    const ease = smooth(clamp(s / 4));
    view.height -= ease * (2.5 - 2.5 * Math.cos(s * 0.38));
    view.turn += ease * 3.2 * Math.sin(s * 0.27);
    return view;
  }
  let i = 0;
  while (i < last - 1 && t > key(i + 1)[0]) i++;
  const [t0, a] = key(i);
  const [t1, b] = key(i + 1);
  const span = t1 - t0;
  const u = clamp((t - t0) / span);
  const [u2, u3] = [u * u, u * u * u];
  for (const part of PARTS) {
    const slope = (k: number) => {
      if (k <= 0 || k >= last) return 0;
      const [p, c, n] = [key(k - 1), key(k), key(k + 1)];
      const before = (c[1][part] - p[1][part]) / (c[0] - p[0]);
      const after = (n[1][part] - c[1][part]) / (n[0] - c[0]);
      return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
    };
    view[part] =
      (2 * u3 - 3 * u2 + 1) * a[part] +
      (u3 - 2 * u2 + u) * span * slope(i) +
      (-2 * u3 + 3 * u2) * b[part] +
      (u3 - u2) * span * slope(i + 1);
  }
  return view;
}

/** Which way each piece drifts, and how much later than the first (AnimatedMythraLogo.css). */
const DRIFT = [
  [9, -16, 0],
  [18, 2, 0.35],
  [2, 16, 0.7],
  [-13, -4, 1.05],
  [2, 16, 0.7],
] as const;

/** The finished mark breathes as the app's own does: each piece drifts apart and back, 5.6 s a turn. */
export function breath(t: number): number[] {
  return DRIFT.flatMap(([x, z, wait]) => {
    const phase = Math.max(0, t - SETTLED_AT - wait);
    const k = (0.5 - 0.5 * Math.cos((phase / 5.6) * Math.PI * 2)) * 0.0085;
    return [x * k, 0, z * k];
  });
}
