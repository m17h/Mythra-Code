import type { Garden } from "./garden.ts";
import { dot, LENS, type Mesh, normalize, type Stand, standAt, type Vec3 } from "./gl.ts";
import { INSTANCE_LAYOUT, type Instance, pack } from "./instances.ts";
import { leafAt, leafMesh, POPPY, POPPY_EYE, petalAt, poppyMesh, tubeMesh } from "./meshes.ts";
import { OVER_PAPER } from "./timeline.ts";

/**
 * The flower that is drawn at the start: the big poppy at the top of the bunch, its stem and two of
 * the bunch's leaves, held up beside it. The drawing is made from the same shapes at rest, seen by
 * the opening's camera, so when it turns real every line is already where the flower is.
 */
export type Sheet = (u: number, v: number) => Vec3;

const PETALS = POPPY.map((ring, i) => ({
  ...ring,
  notch: 0,
  close: 0.98,
  cup: i ? 0.42 : 0.26,
}));

export interface Hero {
  petals: Sheet[];
  eye: Sheet;
  leaves: Sheet[];
  /** The stem's middle, from the root (0) to the flower (1), and how thick it is there. */
  stem: (u: number) => { at: Vec3; radius: number };
  tube: Sheet;
  /** What the scene draws of it, with each vertex's place in the drawing. */
  things: { kind: "flower" | "stem" | "leaf"; mesh: Mesh; sketch: Float32Array; one: HeroOne }[];
}
interface HeroOne {
  data: Float32Array;
  layout: readonly number[];
  /** Its own place in the bunch, how far from it it's held for the drawing, and how large. */
  at: Vec3;
  held: Vec3;
  size: number;
}

/** Where the picture is taken from while it's drawn, and how far away. */
export const DRAWN_FROM = 6.95 / OVER_PAPER.fill / (2 * LENS);
const seen: Stand = standAt(
  [OVER_PAPER.x, OVER_PAPER.target, OVER_PAPER.z],
  OVER_PAPER.height,
  OVER_PAPER.turn,
  DRAWN_FROM,
);
export const PAPER = seen;

/** A place in the scene as the drawing has it: across, up (half the picture's height is 1), and how far. */
export function onPaper(p: Vec3): Vec3 {
  const d: Vec3 = [p[0] - seen.eye[0], p[1] - seen.eye[1], p[2] - seen.eye[2]];
  const far = dot(d, seen.forward);
  return [dot(d, seen.right) / (far * LENS), dot(d, seen.up) / (far * LENS), far];
}

/** The leaves it's drawn with: which way each points, how far up the stem, and how it's found. */
const LEAVES = [
  { yaw: 1.21, up: 0.74, size: 0.72 },
  { yaw: 4.19, up: 0.65, size: 0.62 },
];

function take(from: Instance[], one: Instance | undefined): Instance {
  if (!one) throw new Error("The bunch has no flower to draw");
  from.splice(from.indexOf(one), 1);
  return one;
}

/** Takes the flower out of the bunch (it's drawn on its own from here on), with its shapes at rest. */
export function pickHero(garden: Garden): Hero {
  const big = garden.poppy
    .filter((it) => (it.arrive ?? 0) < 0.22)
    .sort((a, b) => b.size[0] - a.size[0])[0];
  const flower = take(garden.poppy, big);
  const head = flower.from ?? flower.to;
  const stalk = take(
    garden.stems,
    garden.stems.find((it) => it.from === head),
  );

  // As THING_VERTEX places them, open and with no wind.
  const up = normalize([head[0] * 0.36, 1, head[2] * 0.36]);
  const [s, c] = [Math.sin(flower.yaw ?? 0), Math.cos(flower.yaw ?? 0)];
  const lean = s * up[0] + c * up[2];
  const z = normalize([s - up[0] * lean, -up[1] * lean, c - up[2] * lean]);
  const x: Vec3 = [
    up[1] * z[2] - up[2] * z[1],
    up[2] * z[0] - up[0] * z[2],
    up[0] * z[1] - up[1] * z[0],
  ];
  const size = flower.size[0];
  const inFlower = (p: Vec3): Vec3 => [
    head[0] + size * (x[0] * p[0] + up[0] * p[1] + z[0] * p[2]),
    head[1] + size * (x[1] * p[0] + up[1] * p[1] + z[1] * p[2]),
    head[2] + size * (x[2] * p[0] + up[2] * p[1] + z[2] * p[2]),
  ];

  const root = stalk.to;
  const middle = (u: number): Vec3 => {
    const mid: Vec3 = [
      root[0] + (head[0] - root[0]) * 0.35,
      head[1] * 0.62,
      root[2] + (head[2] - root[2]) * 0.35,
    ];
    const at = (i: 0 | 1 | 2) =>
      (1 - u) ** 2 * root[i] + 2 * u * (1 - u) * mid[i] + u * u * head[i];
    return [at(0), at(1), at(2)];
  };
  const onStem = (p: Vec3): Vec3 => {
    const m = middle(p[1]);
    return [m[0] + p[0] * stalk.size[0], m[1], m[2] + p[2] * stalk.size[0]];
  };

  const things: Hero["things"] = [];
  const add = (
    kind: Hero["things"][number]["kind"],
    mesh: Mesh,
    it: Instance,
    pose: (p: Vec3) => Vec3,
    held: Vec3 = [0, 0, 0],
    size = 1,
  ) => {
    const v = mesh.vertices;
    const sketch = new Float32Array((v.length / 9) * 2);
    for (let i = 0; i * 9 < v.length; i++) {
      const at = pose([v[i * 9] ?? 0, v[i * 9 + 1] ?? 0, v[i * 9 + 2] ?? 0]);
      sketch.set(onPaper(at).slice(0, 2), i * 2);
    }
    things.push({
      kind,
      mesh,
      sketch,
      one: { data: pack([it]), layout: INSTANCE_LAYOUT, at: it.to, held, size },
    });
  };
  add("flower", poppyMesh(16, 14, PETALS), flower, inFlower);
  add("stem", tubeMesh(28, 10), stalk, onStem);

  const leaves = LEAVES.map(({ yaw, up: height, size }) => {
    const near = garden.bedLeaves
      .filter((it) => (it.arrive ?? 0) <= 0.2 && Math.abs((it.yaw ?? 0) - yaw) < 0.05)
      .sort((a, b) => Math.abs((a.yaw ?? 0) - yaw) - Math.abs((b.yaw ?? 0) - yaw))[0];
    const leaf = take(garden.bedLeaves, near);
    const joint = middle(height);
    const held: Vec3 = [joint[0] - leaf.to[0], joint[1] - leaf.to[1], joint[2] - leaf.to[2]];
    const [pitch, round] = [leaf.tilt?.[0] ?? 0, leaf.yaw ?? 0];
    const pose = (p: Vec3): Vec3 => {
      const [lx, ly, lz] = p.map((v, i) => v * size * (leaf.size[i] ?? 1)) as [
        number,
        number,
        number,
      ];
      const y = ly * Math.cos(pitch) + lz * Math.sin(pitch);
      const out = lz * Math.cos(pitch) - ly * Math.sin(pitch);
      return [
        joint[0] + lx * Math.cos(round) + out * Math.sin(round),
        joint[1] + y,
        joint[2] - lx * Math.sin(round) + out * Math.cos(round),
      ];
    };
    add("leaf", leafMesh(14, 8), leaf, pose, held, size);
    return (u: number, v: number) => pose(leafAt(u, v));
  });

  return {
    petals: PETALS.flatMap((ring) =>
      Array.from({ length: ring.count }, (_, k): Sheet => {
        const at = petalAt(ring, k);
        return (u, v) => inFlower(at(u, v));
      }),
    ),
    eye: (u, v) => {
      const [a, r] = [v * Math.PI * 2, POPPY_EYE.radius * Math.cos(u * Math.PI * 0.5)];
      const y = POPPY_EYE.base + POPPY_EYE.height * Math.sin(u * Math.PI * 0.5);
      return inFlower([Math.cos(a) * r, y, Math.sin(a) * r]);
    },
    leaves,
    stem: (u) => ({ at: middle(u), radius: stalk.size[0] * (1 - u * 0.3) }),
    tube: (u, v) => {
      const [a, r] = [v * Math.PI * 2, 1 - u * 0.3];
      return onStem([Math.cos(a) * r, u, -Math.sin(a) * r]);
    },
    things,
  };
}
