import { cross, LENS, type Mesh, normalize, type Vec3 } from "./gl.ts";
import { DRAWN_FROM, PAPER } from "./hero.ts";
import { Shape } from "./meshes.ts";
import type { PencilName, Track } from "./sketch.ts";
import { DRAWN } from "./timeline.ts";

/** The pencils themselves: six-sided, sharpened, each drawing its own lines (sketch.ts). */
const RADIUS = 0.034;
const LONG = 1.25;
/** How fast the point widens, and where the wood starts. */
const POINT = 0.235;
const LEAD = 0.011;

/** Half the picture's height is 1 and the tip is at the origin; `part` 1 is the bare wood. */
export function pencilMeshes(): { shaft: Mesh; lead: Mesh } {
  const round = (r: number, y: number, v: number): Vec3 => {
    const a = v * Math.PI * 2;
    return [Math.cos(a) * r, y, -Math.sin(a) * r];
  };
  const side = Math.PI / 3;
  const hex = (v: number) => {
    const a = (v * Math.PI * 2) % side;
    return (RADIUS * Math.cos(side / 2)) / Math.cos(a - side / 2);
  };
  // Where the point meets the six flat sides the paint ends in scallops, as on a real one.
  const shaft = new Shape();
  shaft.patch(
    2,
    48,
    (u, v) => {
      const r = LEAD + (hex(v) - LEAD) * u;
      return round(r, r / POINT, v);
    },
    () => [0, 0, 1],
  );
  for (let k = 0; k < 6; k++)
    shaft.patch(
      1,
      8,
      (u, v) => {
        const at = (k + v * 0.9999) / 6;
        const r = hex(at);
        return round(r, r / POINT + (LONG - r / POINT) * u, at);
      },
      () => [0, 0, 0],
    );
  shaft.patch(
    1,
    24,
    (u, v) => round(hex(v) * (1 - u), LONG, v),
    () => [0, 0, 1],
  );
  const lead = new Shape().patch(
    2,
    16,
    (u, v) => round(0.0022 + (LEAD - 0.0022) * u, (LEAD / POINT) * u, v),
    () => [0, 0, 0],
  );
  return { shaft: shaft.mesh(), lead: lead.mesh() };
}

const smooth = (v: number) => {
  const k = Math.min(1, Math.max(0, v));
  return k * k * (3 - 2 * k);
};

export interface Held {
  /** Its tip and which way it leans over the paper, in the drawing's own units. */
  tip: readonly [number, number];
  lean: readonly [number, number];
  /** How far it's off the paper. */
  lift: number;
  model: Float32Array;
}

/** Seconds a pencil takes to come in, and to leave. */
const COMES = 0.36;
/** Which way each leans, so two at once are never one behind the other. */
const LEAN: Record<PencilName, number> = { graphite: 0.72, coral: 0.92, green: 0.4, wine: 0.8 };

/** Where a pencil is at a moment, or null while it isn't in the picture. */
export function holdPencil(name: PencilName, track: Track, t: number): Held | null {
  const [from, to] = DRAWN[name];
  if (t < from - COMES || t > to + COMES) return null;
  let [low, high] = [0, track.length - 1];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if ((track[mid]?.[0] ?? 0) <= t) low = mid;
    else high = mid;
  }
  const [a, b] = [track[low], track[high]];
  if (!a || !b) return null;
  const k = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0] || 1)));
  const at = (i: 1 | 2 | 3) => a[i] + (b[i] - a[i]) * k;

  // It leans to the upper right, clear of what it draws, and gives a little with the hand.
  const away = 1 - smooth(1 - Math.max(from - t, t - to, 0) / COMES);
  const turn = LEAN[name] + (at(1) - 0.1) * -0.22 + (at(2) - 0.2) * 0.16;
  const [lx, ly] = [Math.cos(turn), Math.sin(turn)];
  const lift = at(3) + away * 0.5;
  const tip = [at(1) + lx * away * 1.9, at(2) + ly * away * 1.9] as const;

  const unit = DRAWN_FROM * LENS;
  const towards = 0.62;
  const flat = Math.sqrt(1 - towards * towards);
  const mix = (r: number, u: number, f: number): Vec3 => [
    PAPER.right[0] * r + PAPER.up[0] * u + PAPER.forward[0] * f,
    PAPER.right[1] * r + PAPER.up[1] * u + PAPER.forward[1] * f,
    PAPER.right[2] * r + PAPER.up[2] * u + PAPER.forward[2] * f,
  ];
  const y = mix(lx * flat, ly * flat, -towards);
  const x = normalize(cross(y, PAPER.forward));
  const z = cross(x, y);
  // The tip stays under its line however near the pencil comes, so it's placed along the line of sight.
  const far = DRAWN_FROM * (1 - lift * 0.12);
  const place = mix(tip[0] * LENS * far, tip[1] * LENS * far, far);
  const e = PAPER.eye;
  // biome-ignore format: one column a line
  const model = new Float32Array([
    x[0] * unit, x[1] * unit, x[2] * unit, 0,
    y[0] * unit, y[1] * unit, y[2] * unit, 0,
    z[0] * unit, z[1] * unit, z[2] * unit, 0,
    e[0] + place[0], e[1] + place[1], e[2] + place[2], 1,
  ]);
  return { tip, lean: [lx * flat, ly * flat], lift, model };
}
