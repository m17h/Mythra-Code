import type { Vec3 } from "./gl.ts";
import { world } from "./mark.ts";

/** The layout THING_VERTEX reads: from, to, size, tilt, two colours. */
export const INSTANCE_LAYOUT = [4, 4, 4, 4, 4, 4] as const;

export interface Instance {
  from?: Vec3;
  to: Vec3;
  /** When it sets off, 0..1 through the move. */
  order?: number;
  size: Vec3;
  yaw?: number;
  tilt?: readonly [number, number];
  arrive?: number;
  leave?: number;
  colour: Vec3;
  gloss?: number;
  second?: Vec3;
  glow?: number;
}

export function pack(list: readonly Instance[]): Float32Array {
  const out = new Float32Array(list.length * 24);
  list.forEach((it, i) => {
    const second = it.second ?? it.colour;
    out.set(
      [
        ...(it.from ?? it.to),
        0,
        ...it.to,
        it.order ?? 0,
        ...it.size,
        it.yaw ?? 0,
        ...(it.tilt ?? [0, 0]),
        it.arrive ?? 0,
        it.leave ?? 0,
        ...it.colour,
        it.gloss ?? 0,
        ...second,
        it.glow ?? 0,
      ],
      i * 24,
    );
  });
  return out;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * The fronts that carry one material into the next, as 0..1 over the mark. Each crosses it its own
 * way, so no two changes look alike. The slab shader has the same `sweep`, `drop` and `ring`.
 */
export const fronts = {
  /** Corner to corner, from the top left. */
  fall: (x: number, y: number) => clamp((world(x, 0) * 0.6 + world(y, 1) * 0.75) / 8.2 + 0.5),
  /** Out from the caret. */
  ring: (x: number, y: number) => clamp(Math.hypot(world(x, 0), world(y, 1) - 1.33) / 6.2),
  /** Left to right. */
  sweep: (x: number, y: number) => clamp((world(x, 0) * 0.9 + world(y, 1) * 0.35) / 8.6 + 0.5),
  /** Top to bottom. */
  drop: (x: number, y: number) => clamp((world(y, 1) * 0.9 - world(x, 0) * 0.4) / 8.6 + 0.5),
};

/** Points no closer than `gap(a, b)`: throw darts, keep the ones that land clear. */
export class Darts {
  readonly points: { x: number; y: number; r: number }[] = [];
  readonly #cells = new Map<number, number[]>();
  readonly #cell: number;
  readonly #overlap: number;

  constructor(cell: number, overlap: number) {
    this.#cell = cell;
    this.#overlap = overlap;
  }

  add(x: number, y: number, r: number): boolean {
    const [cx, cy] = [Math.floor(x / this.#cell), Math.floor(y / this.#cell)];
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cy - 1; j <= cy + 1; j++)
        for (const k of this.#cells.get(i * 4096 + j) ?? []) {
          const p = this.points[k];
          if (p && Math.hypot(p.x - x, p.y - y) < (p.r + r) * this.#overlap) return false;
        }
    const key = cx * 4096 + cy;
    const cell = this.#cells.get(key);
    if (cell) cell.push(this.points.length);
    else this.#cells.set(key, [this.points.length]);
    this.points.push({ x, y, r });
    return true;
  }
}
