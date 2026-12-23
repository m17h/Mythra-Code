import { AUTUMN_FRAGMENT, AUTUMN_VERTEX } from "./autumn-shaders.ts";
import { autumnMesh, LEAF_SHAPES, outline } from "./autumn-shapes.ts";
import { linear, type Program, program, upload, type Vec3 } from "./gl.ts";
import { Darts, fronts, INSTANCE_LAYOUT, type Instance, pack } from "./instances.ts";
import { FIELD_SIZE, type Field, PIECES, type Point, seeded, world } from "./mark.ts";
import { VERTEX_LAYOUT } from "./meshes.ts";
import { DEPTH_FRAGMENT } from "./shaders.ts";
import { GUST_CROSSES, LEAVES_GONE_AT, type Score } from "./timeline.ts";

/** The autumn leaves: they cover the whole mark, a few spill over its edge, and a gust takes them. */
type Random = () => number;
const pick = <T>(from: readonly T[], random: Random): T =>
  from[Math.floor(random() * from.length)] as T;

// The fold darkest, the middle deep, the sides bright, as in every material (garden.ts). Each entry is a
// leaf's colour and the one it's turning to from its edges.
const TONES = [
  [
    [0x7a2018, 0x4a1a12],
    [0x8c2a1a, 0x57200f],
    [0x6b2a16, 0x401a0e],
    [0x932f1e, 0x651a16],
  ],
  [
    [0xf2ae22, 0xe0761a],
    [0xf6c23c, 0xeb9420],
    [0xea8f1c, 0xc9541a],
    [0xf3b52c, 0xb8701e],
    [0xe57d1e, 0xc7431a],
    [0xd9b03a, 0xe08a1e],
    [0xc98a34, 0x8f5520],
  ],
  [
    [0xcf3a1c, 0x9c2016],
    [0xd9481c, 0xb02a18],
    [0xb92a1c, 0x7e1a16],
    [0xdd5a1e, 0xb5301a],
    [0xa8401e, 0x74280f],
  ],
].map((tones) => tones.map((pair) => pair.map(linear) as [Vec3, Vec3]));
const TONE_OF = [0, 1, 2, 1] as const;
/** Under the daisies of the caret: dark, so the caret stands out. */
const UNDER = [0x4a2114, 0x54281a, 0x3c1a10].map(linear);

const OUTLINES = LEAF_SHAPES.map(outline);
const CELL = 1024 / FIELD_SIZE;

/** Points all over each shape, close enough together that no cell under a leaf is missed. */
const FILLS = OUTLINES.map((edge) => {
  const points: Point[] = [];
  for (let z = 0; z <= 1; z += 0.055)
    for (let x = -0.55; x <= 0.55; x += 0.055) {
      let hit = false;
      edge.forEach(([ax, az], i) => {
        const [bx, bz] = edge[(i + 1) % edge.length] as Point;
        if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) hit = !hit;
      });
      // Drawn in a little: a cell the leaf only grazes still counts as bare.
      if (hit) points.push([x * 0.9, 0.45 + (z - 0.45) * 0.93]);
    }
  return points;
});

interface Leaf {
  shape: number;
  x: number;
  y: number;
  angle: number;
  length: number;
}

/** A point of a leaf, in the mark's units. Its middle, not its stalk, is where it lies. */
const on = ({ x, y, angle, length }: Leaf, [px, pz]: Point): Point => {
  const [c, s, z] = [Math.cos(angle), Math.sin(angle), pz - 0.45];
  return [x + (px * c + z * s) * length, y + (z * c - px * s) * length];
};

export function scatter(field: Field, random: Random): Instance[][] {
  const out: Instance[][] = LEAF_SHAPES.map(() => []);
  const covered = new Uint8Array(FIELD_SIZE * FIELD_SIZE);
  const cover = (leaf: Leaf) => {
    for (const point of FILLS[leaf.shape] ?? []) {
      const [x, y] = on(leaf, point);
      covered[Math.floor(y / CELL) * FIELD_SIZE + Math.floor(x / CELL)] = 1;
    }
  };
  /** How far a leaf pokes out of what it may cover. */
  const pokes = (leaf: Leaf, piece: number) => {
    let far = 0;
    for (const point of OUTLINES[leaf.shape] ?? []) {
      const it = field.at(...on(leaf, point));
      if (it.piece === piece) continue;
      // Over the caret is worst, over a neighbour is no harm for a little way.
      const much = it.piece < 0 ? it.edge : it.piece === PIECES.caret ? it.edge * 2 : it.edge * 0.5;
      far = Math.max(far, much);
    }
    return far;
  };
  const lay = (
    leaf: Leaf,
    piece: number,
    height: number,
    lean: number,
    late: number,
    stalk: number,
  ) => {
    // Lower towards the edge, so nothing shows from under them where the camera leans.
    const { piece: at, edge } = field.at(leaf.x, leaf.y);
    const sinks = at < 0 ? 0.2 : 0.2 * (1 - Math.min(1, edge / 34));
    const caret = piece === PIECES.caret;
    // Now and then one from another part of the tree.
    const tones = TONES[random() < 0.05 ? 1 : (TONE_OF[piece as 0 | 1 | 2 | 3] ?? 0)] ?? [];
    const [from, to] = caret ? [pick(UNDER, random), pick(UNDER, random)] : pick(tones, random);
    const k = 0.84 + random() * 0.32;
    const size = leaf.length / 100;
    out[leaf.shape]?.push({
      from: [random(), random(), random()],
      to: [world(leaf.x, 0), caret ? height : height - sinks, world(leaf.y, 1)],
      order:
        fronts.sweep(leaf.x, leaf.y) * GUST_CROSSES + late + random() * 0.1 + random() ** 4 * 0.35,
      size: [size * (0.9 + random() * 0.22), size * (0.5 + random() * 0.9), size],
      yaw: leaf.angle,
      tilt: [(random() - 0.5) * lean, (random() - 0.5) * lean],
      // The caret's last, once the daisies that lie on them are open.
      arrive: caret ? 0.8 + random() * 0.2 : fronts.fall(leaf.x, leaf.y) * 0.8 + random() * 0.2,
      leave: (random() - 0.5) * 0.6,
      colour: [from[0] * k, from[1] * k * (0.92 + random() * 0.16), from[2] * k],
      gloss: 0.1 + random() * 0.12,
      second: to,
      glow: stalk,
    });
    cover(leaf);
  };
  const shapeOf = () => pick([0, 0, 0, 1, 2], random);

  // First the bed: wherever the ground still shows, a leaf goes over it, until it shows nowhere.
  const bare: number[] = [];
  for (let k = 0; k < covered.length; k++) {
    const { piece } = field.at(
      ((k % FIELD_SIZE) + 0.5) * CELL,
      (Math.floor(k / FIELD_SIZE) + 0.5) * CELL,
    );
    if (piece >= 0) bare.push(k);
  }
  for (let i = bare.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [bare[i], bare[j]] = [bare[j] as number, bare[i] as number];
  }
  for (const k of bare) {
    if (covered[k]) continue;
    const x = ((k % FIELD_SIZE) + 0.5) * CELL;
    const y = (Math.floor(k / FIELD_SIZE) + 0.5) * CELL;
    const { piece } = field.at(x, y);
    const caret = piece === PIECES.caret;
    let best: Leaf = { shape: 2, x, y, angle: random() * 6.28, length: 18 };
    let length = caret ? 34 : 50 + random() * 26;
    for (; length > 18; length *= 0.86) {
      const off = length * 0.3;
      const leaf: Leaf = {
        shape: length < 26 ? 2 : shapeOf(),
        x: x + (random() - 0.5) * off,
        y: y + (random() - 0.5) * off,
        angle: random() * 6.28,
        length,
      };
      if (pokes(leaf, piece) > 5) continue;
      best = leaf;
      break;
    }
    lay(best, piece, caret ? 0.28 + random() * 0.06 : 0.3 + random() * 0.1, 0.2, 0.12, 0.15);
    covered[k] = 1;
  }

  // Then the ones on top, looser and more curled.
  const top = new Darts(40, 1);
  for (let i = 0; i < 9000; i++) {
    const [x, y] = [150 + random() * 710, 130 + random() * 750];
    const { piece } = field.at(x, y);
    if (piece < 0 || piece === PIECES.caret) continue;
    const length = 44 + random() * 36;
    const leaf: Leaf = { shape: shapeOf(), x, y, angle: random() * 6.28, length };
    if (pokes(leaf, piece) > 8 || !top.add(x, y, length * 0.24)) continue;
    lay(leaf, piece, 0.42 + random() * 0.14, 0.6, 0.02, random());
  }

  // Last, a few lying over the edge, in twos and threes here and there.
  const spill = new Darts(60, 1);
  for (let i = 0; i < 6000; i++) {
    const [x, y] = [150 + random() * 710, 130 + random() * 750];
    const { piece, edge } = field.at(x, y);
    if (piece < 0 || piece === PIECES.caret || edge > 9) continue;
    const often = Math.sin(x * 0.031 + 1.7) * Math.sin(y * 0.027 + 0.6) + Math.sin((x + y) * 0.013);
    if (often < 0.35) continue;
    const length = 40 + random() * 34;
    const leaf: Leaf = { shape: shapeOf(), x, y, angle: random() * 6.28, length };
    const far = pokes(leaf, piece);
    if (far < 14 || far > 40 || !spill.add(x, y, 12 + random() * 26)) continue;
    lay(leaf, piece, 0.4 + random() * 0.16, 0.5, 0, 1);
  }
  return out;
}

export function buildAutumn(gl: WebGL2RenderingContext, field: Field) {
  const shown = program(gl, AUTUMN_VERTEX, AUTUMN_FRAGMENT);
  const depth = program(gl, AUTUMN_VERTEX, DEPTH_FRAGMENT);
  const leaves = scatter(field, seeded(11)).map((list, i) =>
    upload(gl, autumnMesh(LEAF_SHAPES[i] as (typeof LEAF_SHAPES)[number]), VERTEX_LAYOUT, {
      data: pack(list),
      layout: INSTANCE_LAYOUT,
    }),
  );
  return {
    shown,
    depth,
    triangles: leaves.reduce((sum, it) => sum + it.triangles, 0),
    draw(p: Program, view: Float32Array, s: Score, t: number, aspect: number) {
      if (s.leavesIn <= 0 || t >= LEAVES_GONE_AT) return;
      p.use();
      gl.uniformMatrix4fv(p.at("uView"), false, view);
      gl.uniform1f(p.at("uIn"), s.leavesIn);
      gl.uniform1f(p.at("uTime"), t);
      gl.uniform1f(p.at("uAspect"), aspect);
      leaves.forEach((it, i) => {
        gl.uniform1i(p.at("uShape"), i);
        it.draw();
      });
    },
  };
}
