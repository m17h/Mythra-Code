import type { Mesh, Vec3 } from "./gl.ts";
import { inset, POLYGONS, type Point, triangulate, world } from "./mark.ts";

/**
 * Every shape in the scene, built from curved patches when it starts: petals, leaves, blades, parts.
 * A vertex is a position, a normal and a tint (along, across, part), which the shaders draw veins,
 * tips and centres from, so there are no textures to go soft on a sharp screen.
 */
export const VERTEX_LAYOUT = [3, 3, 3] as const;

export class Shape {
  readonly #vertices: number[] = [];
  readonly #indexes: number[] = [];

  /** A sheet over u, v in 0..1, its normals measured from the sheet itself. */
  patch(
    nu: number,
    nv: number,
    at: (u: number, v: number) => Vec3,
    tint: (u: number, v: number) => Vec3,
  ) {
    const base = this.#vertices.length / 9;
    const e = 0.002;
    for (let i = 0; i <= nu; i++)
      for (let j = 0; j <= nv; j++) {
        const [u, v] = [i / nu, j / nv];
        // Measured just inside the ends, where a petal's tip pinches to a point.
        const [iu, iv] = [Math.min(0.97, Math.max(0.03, u)), Math.min(0.97, Math.max(0.03, v))];
        const [a, b] = [at(iu - e, iv), at(iu + e, iv)];
        const [c, d] = [at(iu, iv - e), at(iu, iv + e)];
        const [px, py, pz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const [qx, qy, qz] = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
        const n = [py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx] as const;
        const l = Math.hypot(...n) || 1;
        this.#vertices.push(...at(u, v), n[0] / l, n[1] / l, n[2] / l, ...tint(u, v));
      }
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const k = base + i * (nv + 1) + j;
        this.#indexes.push(k, k + nv + 1, k + 1, k + 1, k + nv + 1, k + nv + 2);
      }
    return this;
  }

  /** Flat-shaded triangles, three corners at a time. */
  facet(corners: readonly Vec3[], normal: Vec3, tint: Vec3) {
    for (const corner of corners) {
      this.#indexes.push(this.#vertices.length / 9);
      this.#vertices.push(...corner, ...normal, ...tint);
    }
    return this;
  }

  mesh(): Mesh {
    return {
      vertices: new Float32Array(this.#vertices),
      indexes: new Uint32Array(this.#indexes),
    };
  }
}

export interface Ring {
  count: number;
  length: number;
  width: number;
  /** Where the petals leave the centre, how high, and how steeply they climb. */
  from: number;
  height: number;
  rise: number;
  /** How far the tip droops, and how much the petal cups across. */
  droop: number;
  cup: number;
  turn: number;
  /** 1 is a long ellipse; under 1 the widest part moves to the tip. */
  shape: number;
  notch?: number;
  /** How nearly the petal closes at its tip: 0.94 leaves it blunt. */
  close?: number;
}

/** The sheet of a ring's `k`th petal: u runs from the centre to the tip, v across. */
export function petalAt(ring: Ring, k: number): (u: number, v: number) => Vec3 {
  // Petals of one flower differ a little, or it looks stamped.
  const wobble = Math.sin(k * 12.9 + ring.turn * 7) * 0.5;
  const angle = ((k + ring.turn + wobble * 0.14) / ring.count) * Math.PI * 2;
  const length = ring.length * (1 + wobble * 0.09);
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return (u, v) => {
    const q = v * 2 - 1;
    const wide =
      Math.max(0, Math.sin(Math.PI * u ** ring.shape * (ring.close ?? 0.94) + 0.06)) **
        (ring.close ? 0.55 : 0.72) *
      ring.width;
    const along = ring.from + length * u * (1 - (ring.notch ?? 0) * (1 - Math.abs(q)) * u * u);
    const y =
      ring.height +
      ring.rise * u -
      ring.droop * u * u +
      ring.cup * q * q * wide +
      wobble * 0.05 * u +
      (k % 2) * 0.014;
    const x = q * wide;
    return [c * along - s * x, y, s * along + c * x];
  };
}

function petals(shape: Shape, ring: Ring, nu: number, nv: number) {
  for (let k = 0; k < ring.count; k++)
    shape.patch(nu, nv, petalAt(ring, k), (u, v) => [u, v * 2 - 1, 0]);
}

function dome(shape: Shape, radius: number, height: number, base: number) {
  shape.patch(
    3,
    10,
    (u, v) => {
      const a = v * Math.PI * 2;
      const r = radius * Math.sin((1 - u) * Math.PI * 0.5);
      return [Math.cos(a) * r, base + height * Math.sin(u * Math.PI * 0.5), Math.sin(a) * r];
    },
    (u, v) => [u, v, 1],
  );
}

const P = { from: 0.05, cup: 0.42, shape: 0.62, notch: 0.12, count: 3 };
/** A poppy's petals, the lower three first. */
export const POPPY: readonly Ring[] = [
  { ...P, length: 0.98, width: 0.56, height: 0, rise: 0.5, droop: 0.32, turn: 0 },
  { ...P, length: 0.86, width: 0.5, height: 0.05, rise: 0.62, droop: 0.3, turn: 0.5 },
];
export const POPPY_EYE = { radius: 0.17, height: 0.17, base: 0.08 };

/** `nu` and `nv` are how finely each petal is cut: the drawn one is seen close to (hero.ts). */
export function poppyMesh(nu: number, nv: number, rings = POPPY): Mesh {
  const shape = new Shape();
  for (const ring of rings) petals(shape, ring, nu, nv);
  dome(shape, POPPY_EYE.radius, POPPY_EYE.height, POPPY_EYE.base);
  return shape.mesh();
}

/** Four original flowers, each about 1 unit from centre to tip. */
export function flowerMeshes(): Record<"gerbera" | "poppy" | "dahlia" | "daisy", Mesh> {
  const gerbera = new Shape();
  const g = { from: 0.18, cup: 0.5, shape: 0.85 };
  petals(
    gerbera,
    { ...g, count: 15, length: 0.84, width: 0.135, height: 0.02, rise: 0.22, droop: 0.2, turn: 0 },
    4,
    2,
  );
  petals(
    gerbera,
    { ...g, count: 12, length: 0.58, width: 0.11, height: 0.08, rise: 0.3, droop: 0.16, turn: 0.5 },
    3,
    2,
  );
  dome(gerbera, 0.24, 0.13, 0.06);

  const dahlia = new Shape();
  for (let r = 0; r < 5; r++) {
    const t = r / 4;
    petals(
      dahlia,
      {
        count: 13 - r * 2,
        length: 0.86 - t * 0.6,
        width: 0.18 - t * 0.055,
        from: 0.12 - t * 0.08,
        height: t * 0.2,
        rise: 0.16 + t * 0.34,
        droop: 0.12,
        cup: 0.9,
        turn: r * 0.5,
        shape: 0.8,
      },
      3,
      2,
    );
  }

  const daisy = new Shape();
  petals(
    daisy,
    {
      count: 11,
      length: 0.76,
      width: 0.15,
      from: 0.22,
      height: 0.02,
      rise: 0.12,
      droop: 0.12,
      cup: 0.4,
      turn: 0,
      shape: 0.75,
    },
    3,
    2,
  );
  dome(daisy, 0.3, 0.2, 0.02);
  return {
    gerbera: gerbera.mesh(),
    poppy: poppyMesh(5, 4),
    dahlia: dahlia.mesh(),
    daisy: daisy.mesh(),
  };
}

/** A leaf along +z from its stalk, folded a little at the rib. */
export function leafAt(u: number, v: number): Vec3 {
  const q = v * 2 - 1;
  const wide = Math.sin(Math.PI * u ** 0.78) ** 0.85 * 0.27 * (1 - u * 0.15) + 0.008 * (1 - u);
  return [q * wide, Math.abs(q) * wide * 0.5 - u * u * 0.16 + Math.sin(u * 9) * 0.008, u];
}

export function leafMesh(nu = 6, nv = 4): Mesh {
  return new Shape().patch(nu, nv, leafAt, (u, v) => [u, v * 2 - 1, 0]).mesh();
}

export function bladeMesh(): Mesh {
  return new Shape()
    .patch(
      4,
      1,
      (u, v) => [(v * 2 - 1) * (1 - u ** 1.6) * 0.5 + (v * 2 - 1) * 0.02, u, 0],
      (u, v) => [u, v * 2 - 1, 0],
    )
    .mesh();
}

export function tubeMesh(nu = 7, nv = 5): Mesh {
  return new Shape()
    .patch(
      nu,
      nv,
      (u, v) => [
        Math.cos(v * Math.PI * 2) * (1 - u * 0.3),
        u,
        -Math.sin(v * Math.PI * 2) * (1 - u * 0.3),
      ],
      (u) => [u, 0, 0],
    )
    .mesh();
}

/** A unit box standing on the ground, its edges softened by nothing: it's a part on a board. */
export function boxMesh(): Mesh {
  const shape = new Shape();
  const face = (n: Vec3, a: Vec3, b: Vec3, c: Vec3, d: Vec3) =>
    shape.facet([a, b, c, a, c, d], n, [0, 0, 0]);
  const h = 0.5;
  face([0, 1, 0], [-h, 1, -h], [-h, 1, h], [h, 1, h], [h, 1, -h]);
  face([1, 0, 0], [h, 0, -h], [h, 1, -h], [h, 1, h], [h, 0, h]);
  face([-1, 0, 0], [-h, 0, h], [-h, 1, h], [-h, 1, -h], [-h, 0, -h]);
  face([0, 0, 1], [h, 0, h], [h, 1, h], [-h, 1, h], [-h, 0, h]);
  face([0, 0, -1], [-h, 0, -h], [-h, 1, -h], [h, 1, -h], [h, 0, -h]);
  return shape.mesh();
}

/** A unit cylinder standing on the ground. `part` 2 gives its top a drilled hole; `top` narrows it. */
export function drumMesh(part: number, top = 1): Mesh {
  const at = (v: number): Point => [Math.cos(v * Math.PI * 2), Math.sin(v * Math.PI * 2)];
  return new Shape()
    .patch(
      1,
      18,
      (u, v) => {
        const r = 1 + (top - 1) * u;
        return [at(v)[0] * r, u, at(v)[1] * r];
      },
      () => [1, 0, 0],
    )
    .patch(
      2,
      18,
      (u, v) => [at(v)[0] * u * top, 1, at(v)[1] * u * top],
      (u) => [u, 0, part],
    )
    .mesh();
}

/** How high each piece stands: where they overlap, the mark's own stacking shows. */
export const SLAB_TOP = [0.19, 0.24, 0.24, 0.34, 0.28] as const;
const BEVEL = 3.2;

/** The mark's five pieces as slabs with a soft bevel, in one mesh (tint.x is the piece). */
export function slabMesh(): Mesh {
  const shape = new Shape();
  POLYGONS.forEach((outer, piece) => {
    const top = SLAB_TOP[piece] ?? 0.2;
    const inner = inset(outer, BEVEL);
    const tint: Vec3 = [piece, 0, 0];
    const put = (p: Point, y: number): Vec3 => [world(p[0], 0), y, world(p[1], 1)];
    const flat = triangulate(inner).map((i) => put(inner[i] as Point, top));
    shape.facet(flat, [0, 1, 0], tint);
    outer.forEach((a, i) => {
      const j = (i + 1) % outer.length;
      const [b, ia, ib] = [outer[j] as Point, inner[i] as Point, inner[j] as Point];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      let out: Point = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
      if ((ia[0] - a[0]) * out[0] + (ia[1] - a[1]) * out[1] > 0) out = [-out[0], -out[1]];
      const low = top - 0.03;
      const slope: Vec3 = [out[0] * 0.62, 0.78, out[1] * 0.62];
      shape.facet(
        [put(a, low), put(b, low), put(ib, top), put(a, low), put(ib, top), put(ia, top)],
        slope,
        tint,
      );
      shape.facet(
        [put(a, 0), put(b, 0), put(b, low), put(a, 0), put(b, low), put(a, low)],
        [out[0], 0, out[1]],
        tint,
      );
    });
  });
  return shape.mesh();
}

/** A flat frame round a polygon, its corners mitred: the set square. */
export function frameMesh(outer: readonly Point[], width: number, height: number): Mesh {
  const shape = new Shape();
  const inner = inset(outer, width);
  const put = (p: Point, y: number): Vec3 => [p[0], y, p[1]];
  outer.forEach((a, i) => {
    const j = (i + 1) % outer.length;
    const [b, ia, ib] = [outer[j] as Point, inner[i] as Point, inner[j] as Point];
    const quad = (p: Vec3, q: Vec3, r: Vec3, s: Vec3, n: Vec3) =>
      shape.facet([p, q, r, p, r, s], n, [0, 0, 0]);
    quad(put(a, height), put(b, height), put(ib, height), put(ia, height), [0, 1, 0]);
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const out: Vec3 = [(b[1] - a[1]) / l, 0, -(b[0] - a[0]) / l];
    quad(put(a, 0), put(b, 0), put(b, height), put(a, height), out);
    quad(put(ia, 0), put(ib, 0), put(ib, height), put(ia, height), out);
  });
  return shape.mesh();
}
