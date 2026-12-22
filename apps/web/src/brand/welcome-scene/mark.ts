import { CARET, FOLD, LEFT, MID, RIGHT } from "../markPaths.ts";

/**
 * The mark as geometry: its real paths flattened to polygons, and the exact distance from any point
 * to the edge of the piece it's in. Everything the scene places (flowers, blades, traces) asks here.
 * Coordinates are the mark's own 1024-unit box; `world()` puts them on the scene's ground.
 */
export type Point = readonly [number, number];

export const PIECES = { fold: 0, right: 1, mid: 2, left: 3, caret: 4 } as const;
export const PIECE_COUNT = 5;

/** 100 units of the mark are 1 in the scene; the middle of the mark is the scene's origin. */
export const CENTRE: Point = [505, 505];
export const world = (v: number, axis: 0 | 1) => (v - CENTRE[axis]) / 100;

const CURVE_STEPS = 7;

/** Flattens the subset of SVG paths the mark uses: M, L, H, V, Q, C and Z, absolute or relative. */
export function flatten(path: string): Point[] {
  const out: Point[] = [];
  let x = 0;
  let y = 0;
  for (const [, letter = "", body = ""] of path.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const n = (body.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    const relative = letter === letter.toLowerCase();
    const at = (i: number, from: number) => (n[i] ?? 0) + (relative ? from : 0);
    const command = letter.toUpperCase();
    if (command === "H" || command === "V") {
      if (command === "H") x = at(0, x);
      else y = at(0, y);
      out.push([x, y]);
    } else if (command === "Q") {
      for (let i = 0; i + 3 < n.length; i += 4) {
        const [cx, cy, ex, ey] = [at(i, x), at(i + 1, y), at(i + 2, x), at(i + 3, y)];
        for (let s = 1; s <= CURVE_STEPS; s++) {
          const t = s / CURVE_STEPS;
          const [a, b, c] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
          out.push([a * x + b * cx + c * ex, a * y + b * cy + c * ey]);
        }
        x = ex;
        y = ey;
      }
    } else if (command === "C") {
      for (let i = 0; i + 5 < n.length; i += 6) {
        const [cx, cy, dx, dy] = [at(i, x), at(i + 1, y), at(i + 2, x), at(i + 3, y)];
        const [ex, ey] = [at(i + 4, x), at(i + 5, y)];
        for (let s = 1; s <= CURVE_STEPS * 2; s++) {
          const t = s / (CURVE_STEPS * 2);
          const r = 1 - t;
          const [a, b, c, d] = [r * r * r, 3 * r * r * t, 3 * r * t * t, t * t * t];
          out.push([a * x + b * cx + c * dx + d * ex, a * y + b * cy + c * dy + d * ey]);
        }
        x = ex;
        y = ey;
      }
    } else if (command !== "Z") {
      for (let i = 0; i + 1 < n.length; i += 2) {
        [x, y] = [at(i, x), at(i + 1, y)];
        out.push([x, y]);
      }
    }
  }
  // A path may end where it began; the polygon closes itself.
  const [first, last] = [out[0], out.at(-1)];
  if (first && last && out.length > 1 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.01)
    out.pop();
  return out;
}

export const POLYGONS: readonly Point[][] = [FOLD, RIGHT, MID, LEFT, CARET].map(flatten);

// Each polygon's edges as flat numbers (x, y, dx, dy, 1/length²): `look` runs tens of thousands of
// times while the scene is set up, and this keeps that to a few milliseconds.
const EDGES = POLYGONS.map((polygon) =>
  Float64Array.from(
    polygon.flatMap((a, i) => {
      const b = polygon[(i + 1) % polygon.length] as Point;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      return [a[0], a[1], dx, dy, 1 / (dx * dx + dy * dy || 1)];
    }),
  ),
);

function inside(edges: Float64Array, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0; i < edges.length; i += 5) {
    const ay = edges[i + 1] as number;
    const dy = edges[i + 3] as number;
    if (ay > y === ay + dy > y) continue;
    if (x < ((edges[i + 2] as number) * (y - ay)) / dy + (edges[i] as number)) hit = !hit;
  }
  return hit;
}

function squaredDistance(edges: Float64Array, x: number, y: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < edges.length; i += 5) {
    const px = x - (edges[i] as number);
    const py = y - (edges[i + 1] as number);
    const dx = edges[i + 2] as number;
    const dy = edges[i + 3] as number;
    const t = Math.min(1, Math.max(0, (px * dx + py * dy) * (edges[i + 4] as number)));
    const [ox, oy] = [px - t * dx, py - t * dy];
    const d = ox * ox + oy * oy;
    if (d < best) best = d;
  }
  return best;
}

/** The piece seen at a point (-1 outside) and how far it is to that piece's visible edge. */
export function look(x: number, y: number): { piece: number; edge: number } {
  let piece = PIECE_COUNT - 1;
  while (piece >= 0 && !inside(EDGES[piece] as Float64Array, x, y)) piece--;
  let edge = Number.POSITIVE_INFINITY;
  // Edges of pieces underneath aren't seen, so they don't count.
  for (let i = Math.max(0, piece); i < PIECE_COUNT; i++)
    edge = Math.min(edge, squaredDistance(EDGES[i] as Float64Array, x, y));
  return { piece, edge: Math.sqrt(edge) };
}

export const FIELD_SIZE = 256;

export interface Field {
  /** Signed distances to the visible edge (inside is positive), for the shaders. */
  data: Float32Array;
  /** `look()` from the grid: near enough for scattering thousands of things. */
  at(x: number, y: number): { piece: number; edge: number };
}

export function buildField(): Field {
  const data = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  const pieces = new Int8Array(FIELD_SIZE * FIELD_SIZE);
  const cell = 1024 / FIELD_SIZE;
  for (let j = 0; j < FIELD_SIZE; j++)
    for (let i = 0; i < FIELD_SIZE; i++) {
      const { piece, edge } = look((i + 0.5) * cell, (j + 0.5) * cell);
      data[j * FIELD_SIZE + i] = piece < 0 ? -edge : edge;
      pieces[j * FIELD_SIZE + i] = piece;
    }
  return {
    data,
    at(x, y) {
      const i = Math.floor(x / cell);
      const j = Math.floor(y / cell);
      if (i < 0 || j < 0 || i >= FIELD_SIZE || j >= FIELD_SIZE) return { piece: -1, edge: 1024 };
      const k = j * FIELD_SIZE + i;
      return { piece: pieces[k] ?? -1, edge: Math.abs(data[k] ?? 0) };
    },
  };
}

/** Ear clipping: the triangles of a simple polygon, as indexes into it, all wound the same way. */
export function triangulate(polygon: readonly Point[]): number[] {
  const p = (i: number) => polygon[i] as Point;
  const cross = (a: Point, b: Point, c: Point) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const area = polygon.reduce((sum, a, i) => {
    const b = p((i + 1) % polygon.length);
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0);
  const left = polygon.map((_, i) => i);
  if (area < 0) left.reverse();
  const out: number[] = [];
  let guard = left.length * left.length;
  for (let i = 0; left.length > 2 && guard-- > 0; i++) {
    const n = left.length;
    const [ia, ib, ic] = [left[i % n], left[(i + 1) % n], left[(i + 2) % n]] as [
      number,
      number,
      number,
    ];
    const [a, b, c] = [p(ia), p(ib), p(ic)];
    const turn = cross(a, b, c);
    if (turn < 0) continue;
    const blocked =
      turn > 0 &&
      left.some((k) => {
        if (k === ia || k === ib || k === ic) return false;
        const q = p(k);
        return cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0;
      });
    if (blocked) continue;
    if (turn > 0) out.push(ia, ib, ic);
    left.splice((i + 1) % n, 1);
    i--;
  }
  return out;
}

/** The polygon drawn in by `by` units (mitred), for bevels. */
export function inset(polygon: readonly Point[], by: number): Point[] {
  const n = polygon.length;
  const area = polygon.reduce((sum, a, i) => {
    const b = polygon[(i + 1) % n] as Point;
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0);
  const side = area > 0 ? 1 : -1;
  return polygon.map((b, i) => {
    const a = polygon[(i + n - 1) % n] as Point;
    const c = polygon[(i + 1) % n] as Point;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const n1: Point = [(-(b[1] - a[1]) / l1) * side, ((b[0] - a[0]) / l1) * side];
    const n2: Point = [(-(c[1] - b[1]) / l2) * side, ((c[0] - b[0]) / l2) * side];
    const k = by / Math.max(0.35, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [b[0] + (n1[0] + n2[0]) * k, b[1] + (n1[1] + n2[1]) * k];
  });
}

/** A small seeded random (mulberry32): the scene is laid out the same way every time. */
export function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
