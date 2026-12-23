import type { Mesh } from "./gl.ts";
import type { Point } from "./mark.ts";

/**
 * Three autumn leaves, lying in x and z with the stalk at the origin and the tip at z = 1. Each is one
 * half of an outline, mirrored; the shaders draw the veins from the same coordinates.
 */
export interface LeafShape {
  /** Right half, stalk to tip. */
  half: readonly Point[];
  /** Where the surface is cut from to reach an outline point: a hub, or along the midrib. */
  hub: (z: number) => number;
  /** How far it's rounded between those points: lobes are, a maple's teeth aren't. */
  round: number;
  teeth: number;
}

const rib = (z: number) => Math.min(0.94, Math.max(0.03, z));

export const LEAF_SHAPES: readonly LeafShape[] = [
  // Maple: five pointed lobes.
  {
    // biome-ignore format: an outline
    half: [
      [0, 0.04], [0.13, 0], [0.31, 0.02], [0.28, 0.1], [0.38, 0.17], [0.22, 0.25], [0.38, 0.33],
      [0.4, 0.42], [0.56, 0.5], [0.45, 0.56], [0.46, 0.67], [0.33, 0.62], [0.16, 0.56],
      [0.24, 0.71], [0.18, 0.76], [0.17, 0.86], [0.08, 0.86], [0, 1],
    ],
    hub: () => 0.3,
    round: 1,
    teeth: 0,
  },
  // Oak: rounded lobes along a rib.
  {
    // biome-ignore format: an outline
    half: [
      [0, 0], [0.05, 0.09], [0.17, 0.14], [0.18, 0.21], [0.1, 0.27], [0.25, 0.34], [0.27, 0.43],
      [0.13, 0.49], [0.3, 0.58], [0.29, 0.68], [0.14, 0.72], [0.22, 0.81], [0.18, 0.89],
      [0.09, 0.92], [0.05, 0.99], [0, 1],
    ],
    hub: rib,
    round: 3,
    teeth: 0,
  },
  // Beech: a plain oval with a fine, toothed edge.
  {
    // biome-ignore format: an outline
    half: [
      [0, 0], [0.12, 0.07], [0.23, 0.2], [0.29, 0.36], [0.28, 0.52], [0.22, 0.69], [0.12, 0.85],
      [0.04, 0.95], [0, 1],
    ],
    hub: rib,
    round: 3,
    teeth: 0.014,
  },
];

/** The whole outline, up the right side and back down the left. */
export function outline({ half, round, teeth }: LeafShape): Point[] {
  const right: Point[] = [];
  const at = (i: number) => half[Math.min(half.length - 1, Math.max(0, i))] as Point;
  for (let i = 0; i < half.length - 1; i++)
    for (let s = 0; s < round; s++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      const u = s / round;
      const on = (k: 0 | 1) =>
        0.5 *
        (2 * b[k] +
          (c[k] - a[k]) * u +
          (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u +
          (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u * u * u);
      const x = Math.max(0, on(0));
      right.push([x > 0 ? x + (right.length % 2 ? teeth : -teeth) : 0, on(1)]);
    }
  right.push(at(half.length - 1));
  return [
    ...right,
    ...right
      .slice(1, -1)
      .map(([x, z]): Point => [-x, z])
      .reverse(),
  ];
}

/** How a dry leaf lies: folded a little at its rib, tip and sides curling, the edge wavy. */
const lie = (x: number, z: number) =>
  0.3 * Math.abs(x) -
  0.55 * x * x +
  0.34 * (z - 0.45) ** 2 +
  0.022 * Math.sin(z * 11 + x * 9) * Math.min(1, Math.abs(x) * 5);

/** From the rib to the edge in `RINGS` steps; tint is (how near the edge, which side, 1 for the stalk). */
const RINGS = 3;
export function autumnMesh(shape: LeafShape): Mesh {
  const vertices: number[] = [];
  const indexes: number[] = [];
  const put = (x: number, z: number, tint: readonly number[]) => {
    const e = 0.01;
    const dx = (lie(x + e, z) - lie(x - e, z)) / (2 * e);
    const dz = (lie(x, z + e) - lie(x, z - e)) / (2 * e);
    const l = Math.hypot(dx, 1, dz);
    vertices.push(x, lie(x, z), z, -dx / l, 1 / l, -dz / l, ...tint);
  };
  const edge = outline(shape);
  for (const [x, z] of edge)
    for (let r = 0; r <= RINGS; r++) {
      const [u, from] = [r / RINGS, shape.hub(z)];
      put(x * u, from + (z - from) * u, [u, Math.sign(x), 0]);
    }
  const row = RINGS + 1;
  edge.forEach((_, i) => {
    const next = (i + 1) % edge.length;
    for (let r = 0; r < RINGS; r++) {
      const [a, b] = [i * row + r, next * row + r];
      indexes.push(a, b, a + 1, a + 1, b, b + 1);
    }
  });
  // The stalk.
  const base = vertices.length / 9;
  for (let s = 0; s <= 3; s++)
    for (const side of [-1, 1])
      put(0.07 * (s / 3) ** 2 + side * (0.011 + 0.005 * (s / 3)), 0.05 - s * 0.08, [0, side, 1]);
  for (let s = 0; s < 3; s++) {
    const k = base + s * 2;
    indexes.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
  }
  return { vertices: new Float32Array(vertices), indexes: new Uint32Array(indexes) };
}
