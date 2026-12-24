import type { CSSProperties } from "react";
import { useLayoutEffect, useRef } from "react";
import styles from "./Icon.module.css";

/**
 * The Mythra icon family (round 3.1, icons.js): a 16 px grid, 1.5 px strokes, round caps and joins.
 * Media glyphs (play, stop) are solid; everything else is outlined. Sizes are 12, 14 or 16
 * (primitives.md), never in between.
 */
type Shape =
  | { d: string; fill?: true; w?: number }
  | { c: [number, number, number]; fill?: true }
  | { r: [number, number, number, number, number]; fill?: true };

const dot = (cx: number, cy: number, r = 1.1): Shape => ({ c: [cx, cy, r], fill: true });

function gearPath() {
  const pts: string[] = [];
  const step = (Math.PI * 2) / 8;
  for (let i = 0; i < 8; i++) {
    const a = i * step - Math.PI / 2;
    for (const [ang, r] of [
      [a - step * 0.3, 5.0],
      [a - step * 0.17, 6.6],
      [a + step * 0.17, 6.6],
      [a + step * 0.3, 5.0],
    ] as const) {
      pts.push(`${(8 + r * Math.cos(ang)).toFixed(2)} ${(8 + r * Math.sin(ang)).toFixed(2)}`);
    }
  }
  return `M${pts.join("L")}Z`;
}

const STAR =
  "m8 2.1 1.8 3.7 4.05.58-2.93 2.86.7 4.03L8 11.36l-3.62 1.91.7-4.03-2.93-2.86 4.05-.58z";

const ICONS = {
  search: [{ c: [7, 7, 4.25] }, { d: "m10.2 10.2 3.3 3.3" }],
  compose: [
    {
      d: "M13.25 8.75v3.5a1.5 1.5 0 0 1-1.5 1.5h-8a1.5 1.5 0 0 1-1.5-1.5v-8a1.5 1.5 0 0 1 1.5-1.5h3.5",
    },
    { d: "M11.6 2.4a1.27 1.27 0 0 1 1.8 1.8L8.2 9.4l-2.4.6.6-2.4z" },
  ],
  inbox: [
    { d: "M2.25 9.25h3l.9 1.75h3.7l.9-1.75h3" },
    {
      d: "M4.1 3.25h7.8a1 1 0 0 1 .95.68l1.4 4.27V12a1.75 1.75 0 0 1-1.75 1.75H3.5A1.75 1.75 0 0 1 1.75 12V8.2l1.4-4.27a1 1 0 0 1 .95-.68z",
    },
  ],
  sidebar: [{ r: [2, 2.75, 12, 10.5, 2] }, { d: "M6.25 2.75v10.5" }],
  /** A project's plan as a board: three columns. */
  board: [
    { r: [1.75, 2.75, 3.25, 10.5, 1] },
    { r: [6.375, 2.75, 3.25, 6.25, 1] },
    { r: [11, 2.75, 3.25, 8.5, 1] },
  ],
  /** A chat (no project, decisions/0010): a speech bubble. */
  chat: [
    {
      d: "M4.25 2.75h7.5a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H8.5l-3.25 2.5v-2.5h-1a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z",
    },
  ],
  "chevron-right": [{ d: "M6.25 3.75 10.5 8l-4.25 4.25" }],
  "chevron-down": [{ d: "M3.75 6.25 8 10.5l4.25-4.25" }],
  play: [
    {
      d: "M5 3.4v9.2a.6.6 0 0 0 .9.52l7.6-4.6a.6.6 0 0 0 0-1.03L5.9 2.88A.6.6 0 0 0 5 3.4z",
      fill: true,
    },
  ],
  stop: [{ r: [4, 4, 8, 8, 1.5], fill: true }],
  terminal: [{ r: [1.75, 2.75, 12.5, 10.5, 2] }, { d: "m4.75 6.25 2 1.75-2 1.75M8.5 10h2.75" }],
  more: [dot(3.5, 8), dot(8, 8), dot(12.5, 8)],
  gauge: [
    { d: "M2.75 11.75a5.25 5.25 0 1 1 10.5 0" },
    { d: "m8 11.75 2.6-3.4" },
    dot(8, 11.75, 0.95),
  ],
  /** Drag to reorder. */
  grip: [dot(6, 4), dot(10, 4), dot(6, 8), dot(10, 8), dot(6, 12), dot(10, 12)],
  gear: [{ d: gearPath() }, { c: [8, 8, 2.1] }],
  plus: [{ d: "M8 3.25v9.5M3.25 8h9.5" }],
  x: [{ d: "m4 4 8 8M12 4l-8 8" }],
  check: [{ d: "m3.25 8.5 3 3 6.5-7" }],
  "check-circle": [{ c: [8, 8, 6.25] }, { d: "m5.4 8.2 1.8 1.8 3.5-3.7" }],
  "x-circle": [{ c: [8, 8, 6.25] }, { d: "m5.9 5.9 4.2 4.2M10.1 5.9l-4.2 4.2" }],
  clock: [{ c: [8, 8, 6.25] }, { d: "M8 4.75V8l2.25 1.5" }],
  circle: [{ c: [8, 8, 5.25] }],
  "arrow-left": [{ d: "M13 8H3M7.25 3.75 3 8l4.25 4.25" }],
  "arrow-right": [{ d: "M3 8h10M8.75 3.75 13 8l-4.25 4.25" }],
  "arrow-up": [{ d: "M8 13V3M3.75 7.25 8 3l4.25 4.25" }],
  "arrow-down": [{ d: "M8 3v10M3.75 8.75 8 13l4.25-4.25" }],
  /** A Git branch: a line, and one that leaves it. */
  branch: [
    { c: [4.5, 3.75, 1.75] },
    { c: [4.5, 12.25, 1.75] },
    { c: [11.5, 5.25, 1.75] },
    { d: "M4.5 5.5v5M11.5 7c0 2.25-1.5 2.75-3.5 3-1.6.2-2.6.5-3.1 1" },
  ],
  /** Land: down onto your branch. */
  land: [{ d: "M8 2.5v7.25M4.75 6.75 8 10l3.25-3.25M3 13.25h10" }],
  /** Disk space: a drive with its light. */
  disk: [{ r: [1.75, 4.25, 12.5, 7.5, 1.75] }, { d: "M4.5 8h3.75" }, dot(11.25, 8, 0.9)],
  flag: [{ d: "M3.5 14V2.5M3.5 3h8.25l-1.75 2.75L11.75 8.5H3.5" }],
  file: [
    {
      d: "M9.25 1.75H4.5A1.5 1.5 0 0 0 3 3.25v9.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5V5.5z",
    },
    { d: "M9.25 1.75V5.5H13" },
  ],
  /** The user guide: an open book. */
  book: [
    {
      d: "M8 4.5C6.6 3.4 4.6 2.9 1.9 2.9v9.4c2.7 0 4.7.5 6.1 1.6 1.4-1.1 3.4-1.6 6.1-1.6V2.9C11.4 2.9 9.4 3.4 8 4.5z",
    },
    { d: "M8 4.5v9.4" },
  ],
  folder: [
    {
      d: "M1.75 4.75a1.5 1.5 0 0 1 1.5-1.5h2.9l1.6 1.75h5a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5H3.25a1.5 1.5 0 0 1-1.5-1.5z",
    },
  ],
  "folder-plus": [
    {
      d: "M1.75 4.75a1.5 1.5 0 0 1 1.5-1.5h2.9l1.6 1.75h5a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5H3.25a1.5 1.5 0 0 1-1.5-1.5z",
    },
    { d: "M8 7.5v3.75M6.125 9.375h3.75" },
  ],
  agents: [
    { c: [8, 3.75, 1.75] },
    { c: [3.75, 12, 1.75] },
    { c: [12.25, 12, 1.75] },
    { d: "M7.1 5.3 4.7 10.4M8.9 5.3l2.4 5.1M5.5 12h5" },
  ],
  archive: [
    { r: [2, 3, 12, 3.25, 1] },
    { d: "M3.25 6.25v6a1.5 1.5 0 0 0 1.5 1.5h6.5a1.5 1.5 0 0 0 1.5-1.5v-6M6.5 9h3" },
  ],
  pencil: [{ d: "M10.6 2.6a1.5 1.5 0 0 1 2.1 2.1L5.5 11.9l-2.9.8.8-2.9z" }],
  undo: [{ d: "M6 3.25 2.75 6.5 6 9.75" }, { d: "M2.75 6.5h6.75a3.5 3.5 0 0 1 0 7H7.25" }],
  /** Feedback on a passage (decisions/0017, 18): a pair of quote marks. */
  quote: [
    { d: "M6.5 3.75C4.25 4.5 2.75 6.2 2.75 8.6v3h4v-4h-3.9" },
    { d: "M13 3.75c-2.25.75-3.75 2.45-3.75 4.85v3h4v-4h-3.9" },
  ],
  /** Pin to Done when (M4.1), its Re-run and its Sign off (round 3.2, icons.js). */
  star: [{ d: STAR }],
  "star-filled": [{ d: STAR }, { d: STAR, fill: true }],
  pin: [{ d: "M5.5 2.25h5M6.5 2.25v4l-2 2.5h7l-2-2.5v-4M8 8.75v5" }],
  restart: [{ d: "M2.75 8a5.25 5.25 0 1 0 1.6-3.8M2.75 2.75v2.75H5.5" }],
  signoff: [
    {
      d: "M2.75 11.5c1.5-.2 2.4-1.6 3-3.4.5-1.6 1.6-1.7 1.6-.3 0 1.9-1.2 3.6-.3 3.6.8 0 1.2-1.6 2-1.6.6 0 .5 1.3 1.1 1.3.4 0 .9-.5 1.6-.9",
    },
    { d: "M2.75 13.75h10.5" },
  ],
  sun: [
    { c: [8, 8, 2.75] },
    {
      d: "M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05",
    },
  ],
  moon: [{ d: "M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z" }],
  keyboard: [
    { r: [1.75, 3.75, 12.5, 8.5, 1.5] },
    { d: "M4.5 6.5h.01M7 6.5h.01M9.5 6.5h.01M12 6.5h.01M5 9.5h6" },
  ],
  palette: [
    {
      d: "M8 1.75a6.25 6.25 0 0 0 0 12.5c.9 0 1.4-.6 1.4-1.3 0-.9-.8-1.2-.8-2 0-.6.5-1.1 1.1-1.1h1.6a2.95 2.95 0 0 0 2.95-2.95C14.25 4.2 11.45 1.75 8 1.75z",
    },
    dot(4.75, 7.5, 0.85),
    dot(6.5, 4.75, 0.85),
    dot(9.75, 4.75, 0.85),
  ],
  plug: [{ d: "M5.75 1.75v3M10.25 1.75v3M3.75 4.75h8.5v2.5a4.25 4.25 0 0 1-8.5 0zM8 11.5v2.75" }],
  relay: [
    { c: [3.75, 8, 1.75] },
    { c: [12.25, 4, 1.75] },
    { c: [12.25, 12, 1.75] },
    { d: "M5.4 7.2 10.6 4.8M5.4 8.8l5.2 2.4" },
  ],
  /** Another attempt at the same task: one start, two ways on. */
  fork: [
    { d: "M8 13.75v-3.5c0-2.5-4-1.75-4-6.5M8 10.25c0-2.5 4-1.75 4-6.5" },
    { d: "M2 5.25 4 3.25l2 2M10 5.25l2-2 2 2" },
  ],
  /** Share a thread: out of the app, as a file. */
  share: [
    { d: "M8 9.75V2.25M5 5l3-3 3 3" },
    {
      d: "M5 7.25H4.25a1.5 1.5 0 0 0-1.5 1.5v3.5a1.5 1.5 0 0 0 1.5 1.5h7.5a1.5 1.5 0 0 0 1.5-1.5v-3.5a1.5 1.5 0 0 0-1.5-1.5H11",
    },
  ],
  sliders: [
    { d: "M2.75 4.5h6.5M12.25 4.5h1M2.75 11.5h1M6.75 11.5h6.5" },
    { c: [10.75, 4.5, 1.5] },
    { c: [5.25, 11.5, 1.5] },
  ],
  /** Empties a panel's output. */
  clear: [{ c: [8, 8, 5.75] }, { d: "m4 12 8-8" }],
  /** Opens outside the app. */
  external: [
    {
      d: "M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.75 9.5v2.75a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H6.5",
    },
  ],
  /** Instructions agents read: a closed book. */
  "book-closed": [
    {
      d: "M3.25 12.75V3.5A1.75 1.75 0 0 1 5 1.75h7.75v9.5H5a1.75 1.75 0 0 0-1.75 1.75A1.75 1.75 0 0 0 5 14.75h7.75",
    },
  ],
  checks: [
    { d: "m2.25 4.25 1.25 1.25 2.25-2.5M2.25 10.25l1.25 1.25 2.25-2.5M8.25 4.5h5.5M8.25 10.5h5.5" },
  ],
  sparkle: [
    {
      d: "M8 1.75c.45 3.1 1.55 4.2 4.75 4.75C9.55 7.05 8.45 8.15 8 11.25 7.55 8.15 6.45 7.05 3.25 6.5 6.45 5.95 7.55 4.85 8 1.75z",
    },
    {
      d: "M12.5 10.25c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2z",
    },
  ],
  eye: [
    { d: "M1.5 8s2.35-4.5 6.5-4.5S14.5 8 14.5 8s-2.35 4.5-6.5 4.5S1.5 8 1.5 8z" },
    { c: [8, 8, 2] },
  ],
  shield: [{ d: "M8 1.75 13 3.6v4.2c0 3-2.05 5.25-5 6.45-2.95-1.2-5-3.45-5-6.45V3.6z" }],
  person: [
    { c: [8, 5.25, 2.75] },
    { d: "M2.75 13.75c.55-2.6 2.7-4.25 5.25-4.25s4.7 1.65 5.25 4.25" },
  ],
  mic: [{ r: [5.75, 1.75, 4.5, 7.5, 2.25] }, { d: "M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2" }],
  /** The composer's send arrow: a little shorter than arrow-up, to sit in its round button. */
  send: [{ d: "M8 13V3.5M3.75 7.75 8 3.5l4.25 4.25" }],
  queue: [{ d: "M2.75 4h10.5M2.75 8h10.5M2.75 12h6" }, { d: "m11 10.5 2 1.5-2 1.5" }],
  image: [
    { r: [2, 2.75, 12, 10.5, 2] },
    { c: [5.75, 6.25, 1.25] },
    { d: "m2.5 12 3.75-3.5 2.5 2.25 2-1.75 3 2.75" },
  ],
  /** Three quarters of a ring, which the composer turns. */
  arc: [{ d: "M8 1.75a6.25 6.25 0 1 1-6.25 6.25" }],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;
export type IconSize = 12 | 14 | 16 | 20 | 32;

function shape(s: Shape, i: number) {
  const fill = s.fill ? { fill: "currentColor", stroke: "none" } : {};
  if ("d" in s) return <path key={i} d={s.d} {...fill} />;
  if ("c" in s) return <circle key={i} cx={s.c[0]} cy={s.c[1]} r={s.c[2]} {...fill} />;
  const [x, y, width, height, rx] = s.r;
  return <rect key={i} x={x} y={y} width={width} height={height} rx={rx} {...fill} />;
}

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: IconSize;
  className?: string | undefined;
}) {
  return (
    <svg
      className={className ? `${styles.icon} ${className}` : styles.icon}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {(ICONS[name] as Shape[]).map(shape)}
    </svg>
  );
}

const SPIN_MS = 900;

/**
 * The turning arc: the only spinner. Every spinner on screen turns in one phase (motion.md rule 7),
 * so ten working agents read as one rhythm: each starts its loop where the shared clock already is.
 */
export function Spinner({ size = 14 }: { size?: IconSize }) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--spin-phase", `${-(performance.now() % SPIN_MS)}ms`);
  }, []);
  return (
    <svg
      ref={ref}
      className={styles.spin}
      style={{ "--spin-ms": `${SPIN_MS}ms` } as CSSProperties}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity=".2" strokeWidth="1.6" />
      <path
        d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
