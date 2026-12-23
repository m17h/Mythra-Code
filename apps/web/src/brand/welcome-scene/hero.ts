import { LEANS, type Pose, poseAt, REST } from "./cel.ts";
import type { Garden } from "./garden.ts";
import { cross, dot, LENS, type Mesh, normalize, type Stand, standAt, type Vec3 } from "./gl.ts";
import { INSTANCE_LAYOUT, type Instance, pack } from "./instances.ts";
import { leafAt, leafMesh, POPPY, POPPY_EYE, petalAt, poppyMesh, tubeMesh } from "./meshes.ts";
import { OVER_PAPER, WAKES_AT } from "./timeline.ts";

/**
 * The flower that is drawn at the start: the big poppy at the top of the bunch, its stem and two of
 * the bunch's leaves, held up beside it. Every drawing is made from the same shapes in the same pose
 * (cel.ts), seen by the opening's camera, so when it turns real each line is already where the flower is.
 */
export type Sheet = (u: number, v: number) => Vec3;

const PETALS = POPPY.map((ring, i) => ({
  ...ring,
  notch: 0,
  close: 0.98,
  cup: i ? 0.42 : 0.26,
}));

/** Its shapes in one pose, for the drawing. */
export interface Shapes {
  petals: Sheet[];
  eye: Sheet;
  leaves: Sheet[];
  /** The stem's middle, from the root (0) to the flower (1), and how thick it is there. */
  stem: (u: number) => { at: Vec3; radius: number };
  tube: Sheet;
}
/** A pose as THING_VERTEX takes it: how far the head goes, and how the petals or a leaf turn. */
export interface Moved {
  sway: Vec3;
  /** Petals: how far they fold up, and how much more towards one side. A leaf: its pitch. */
  fold: Vec3;
}
export interface Hero {
  posed(pose: Pose): Shapes;
  /** What the scene draws of it, with each vertex's place in the drawing. */
  things: {
    kind: "flower" | "stem" | "leaf";
    mesh: Mesh;
    sketch: Float32Array;
    one: HeroOne;
    moved: (pose: Pose) => Moved;
  }[];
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

  const yaw = [Math.sin(flower.yaw ?? 0), Math.cos(flower.yaw ?? 0)] as const;
  const root = stalk.to;
  /** The head goes across the picture, so it's the same way in the drawing as in the scene. */
  const across = seen.right;
  const swayed = ({ sway, bob }: Pose): Vec3 => [across[0] * sway, bob, across[2] * sway];
  const folded = ({ fold, drag }: Pose): Vec3 => [
    fold,
    drag * (across[0] * yaw[1] - across[2] * yaw[0]),
    drag * (across[0] * yaw[0] + across[2] * yaw[1]),
  ];

  // As THING_VERTEX places them, open and with no wind.
  const inFlower = (pose: Pose) => {
    const [sway, fold] = [swayed(pose), folded(pose)];
    const at: Vec3 = [head[0] + sway[0], head[1] + sway[1], head[2] + sway[2]];
    const up = normalize([head[0] * 0.36 + sway[0] * LEANS, 1, head[2] * 0.36 + sway[2] * LEANS]);
    const lean = yaw[0] * up[0] + yaw[1] * up[2];
    const z = normalize([yaw[0] - up[0] * lean, -up[1] * lean, yaw[1] - up[2] * lean]);
    const x = cross(up, z);
    const size = flower.size[0];
    return ([px, py, pz]: Vec3, petal: boolean): Vec3 => {
      let p: Vec3 = [px, py, pz];
      if (petal) {
        const r = Math.hypot(px, pz) || 1e-4;
        const [ox, oz] = [px / r, pz / r];
        const e = fold[0] + fold[1] * ox + fold[2] * oz;
        const [c, s] = [Math.cos(e), Math.sin(e)];
        const out = r * c - py * s;
        p = [ox * out, r * s + py * c, oz * out];
      }
      const to = (i: 0 | 1 | 2) => at[i] + size * (x[i] * p[0] + up[i] * p[1] + z[i] * p[2]);
      return [to(0), to(1), to(2)];
    };
  };
  const middle = (u: number, sway: Vec3): Vec3 => {
    const top: Vec3 = [head[0] + sway[0], head[1] + sway[1], head[2] + sway[2]];
    const mid: Vec3 = [
      root[0] + (top[0] - root[0]) * 0.35,
      top[1] * 0.62,
      root[2] + (top[2] - root[2]) * 0.35,
    ];
    const at = (i: 0 | 1 | 2) => (1 - u) ** 2 * root[i] + 2 * u * (1 - u) * mid[i] + u * u * top[i];
    return [at(0), at(1), at(2)];
  };
  const onStem = (p: Vec3, sway: Vec3): Vec3 => {
    const m = middle(p[1], sway);
    return [m[0] + p[0] * stalk.size[0], m[1], m[2] + p[2] * stalk.size[0]];
  };
  const leaves = LEAVES.map(({ yaw, up: height, size }, i) => {
    const near = garden.bedLeaves
      .filter((it) => (it.arrive ?? 0) <= 0.2 && Math.abs((it.yaw ?? 0) - yaw) < 0.05)
      .sort((a, b) => Math.abs((a.yaw ?? 0) - yaw) - Math.abs((b.yaw ?? 0) - yaw))[0];
    const leaf = take(garden.bedLeaves, near);
    const round = leaf.yaw ?? 0;
    const lifted = (pose: Pose) => pose.leaves[i as 0 | 1];
    const posed = (pose: Pose) => {
      const joint = middle(height, swayed(pose));
      const pitch = (leaf.tilt?.[0] ?? 0) + lifted(pose);
      const [cp, sp, cr, sr] = [Math.cos(pitch), Math.sin(pitch), Math.cos(round), Math.sin(round)];
      return (p: Vec3): Vec3 => {
        const lx = p[0] * size * leaf.size[0];
        const ly = p[1] * size * leaf.size[1];
        const lz = p[2] * size * leaf.size[2];
        const out = lz * cp - ly * sp;
        return [
          joint[0] + lx * cr + out * sr,
          joint[1] + ly * cp + lz * sp,
          joint[2] - lx * sr + out * cr,
        ];
      };
    };
    const still = middle(height, swayed(REST));
    const held: Vec3 = [still[0] - leaf.to[0], still[1] - leaf.to[1], still[2] - leaf.to[2]];
    const moved = (pose: Pose): Moved => {
      const joint = middle(height, swayed(pose));
      const sway: Vec3 = [joint[0] - still[0], joint[1] - still[1], joint[2] - still[2]];
      return { sway, fold: [lifted(pose), 0, 0] };
    };
    return { leaf, size, held, posed, moved };
  });

  // The drawing the real flower wears is the last one of the film.
  const last = poseAt(WAKES_AT);
  const things: Hero["things"] = [];
  const add = (
    kind: Hero["things"][number]["kind"],
    mesh: Mesh,
    it: Instance,
    pose: (p: Vec3, part: number) => Vec3,
    moved: (pose: Pose) => Moved,
    held: Vec3 = [0, 0, 0],
    size = 1,
  ) => {
    const v = mesh.vertices;
    const sketch = new Float32Array((v.length / 9) * 2);
    for (let i = 0; i < v.length; i += 9) {
      const at = pose([v[i] ?? 0, v[i + 1] ?? 0, v[i + 2] ?? 0], v[i + 8] ?? 0);
      sketch.set(onPaper(at).slice(0, 2), (i / 9) * 2);
    }
    const one = { data: pack([it]), layout: INSTANCE_LAYOUT, at: it.to, held, size };
    things.push({ kind, mesh, sketch, one, moved });
  };
  const both = (pose: Pose): Moved => ({ sway: swayed(pose), fold: folded(pose) });
  const wakes = inFlower(last);
  add("flower", poppyMesh(16, 14, PETALS), flower, (p, part) => wakes(p, part < 0.5), both);
  add("stem", tubeMesh(28, 10), stalk, (p) => onStem(p, swayed(last)), both);
  for (const { leaf, size, held, posed, moved } of leaves)
    add("leaf", leafMesh(14, 8), leaf, posed(last), moved, held, size);

  const posed = (pose: Pose): Shapes => {
    const [flowerAt, sway] = [inFlower(pose), swayed(pose)];
    return {
      petals: PETALS.flatMap((ring) =>
        Array.from({ length: ring.count }, (_, k): Sheet => {
          const at = petalAt(ring, k);
          return (u, v) => flowerAt(at(u, v), true);
        }),
      ),
      eye: (u, v) => {
        const [a, r] = [v * Math.PI * 2, POPPY_EYE.radius * Math.cos(u * Math.PI * 0.5)];
        const y = POPPY_EYE.base + POPPY_EYE.height * Math.sin(u * Math.PI * 0.5);
        return flowerAt([Math.cos(a) * r, y, Math.sin(a) * r], false);
      },
      leaves: leaves.map((it): Sheet => {
        const at = it.posed(pose);
        return (u, v) => at(leafAt(u, v));
      }),
      stem: (u) => ({ at: middle(u, sway), radius: stalk.size[0] * (1 - u * 0.3) }),
      tube: (u, v) => {
        const [a, r] = [v * Math.PI * 2, 1 - u * 0.3];
        return onStem([Math.cos(a) * r, u, -Math.sin(a) * r], sway);
      },
    };
  };
  return { posed, things };
}
