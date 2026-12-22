import { linear, type Vec3 } from "./gl.ts";
import { Darts, fronts, type Instance } from "./instances.ts";
import { type Field, look, PIECES, world } from "./mark.ts";

/** The living half of the scene: the bunch of flowers, the leaves, the grass. */
type Random = () => number;
const pick = <T>(from: readonly T[], random: Random): T =>
  from[Math.floor(random() * from.length)] as T;

const vary = (c: Vec3, by: number, random: Random): Vec3 => {
  const k = 1 + (random() - 0.5) * by;
  return [c[0] * k, c[1] * (k + (random() - 0.5) * by * 0.4), c[2] * k];
};

// Each piece keeps the tone it has in the mark (fold darkest, middle deep, the rest bright) in every
// material, which is what lets the mark be read at a glance when its outline is made of petals.
const AMBER = [0xffb52e, 0xffa21f, 0xffc548, 0xffd268, 0xff9a1c].map(linear);
const CORAL = [0xf4511e, 0xee4420, 0xff6a2a, 0xe63a1a].map(linear);
const WINE = [0xb3202c, 0xc42a2a, 0x9c1a35, 0xcf3a24].map(linear);
const CREAM = [0xfff3dc, 0xfffaf0].map(linear);
const FLOWER_TONES = [WINE, AMBER, CORAL, AMBER, CREAM];
const GOLD = linear(0xf2a516);
const UMBER = linear(0x5a2413);

const LEAF_TONES = [
  [0x14502f, 0x1b5c33, 0x0f4530],
  [0x7fb53c, 0x93c247, 0x6fa838],
  [0x2f7d3b, 0x388a40, 0x27703a],
  [0x86ba3f, 0x9ac94c, 0x74ab3a],
].map((tones) => tones.map(linear));
const GRASS_TONES = [
  [0x2c6b2a, 0x337530],
  [0xa3c93a, 0xb4d448, 0x94bf36],
  [0x4f9a30, 0x5aa636],
  [0xa8cd3e, 0xb9d74c, 0x98c238],
].map((tones) => tones.map(linear));
const STEM = linear(0x4c7a35);

export interface Garden {
  gerbera: Instance[];
  poppy: Instance[];
  dahlia: Instance[];
  daisy: Instance[];
  stems: Instance[];
  bedLeaves: Instance[];
  leaves: Instance[];
  grass: Instance[];
  /** Daisies where the caret is, while the rest is leaves and grass. */
  meadow: Instance[];
  garland: Instance[];
  garlandDahlias: Instance[];
  garlandLeaves: Instance[];
}

const BUNCH_RADIUS = 2.55;

export function plantGarden(field: Field, random: Random): Garden {
  const garden: Garden = {
    gerbera: [],
    poppy: [],
    dahlia: [],
    daisy: [],
    stems: [],
    bedLeaves: [],
    leaves: [],
    grass: [],
    meadow: [],
    garland: [],
    garlandDahlias: [],
    garlandLeaves: [],
  };
  flowers(garden, field, random);
  leaves(garden, field, random);
  grass(garden, field, random);
  garland(garden, random);
  return garden;
}

function flowers(garden: Garden, field: Field, random: Random) {
  // Big flowers first, then smaller ones into the gaps and the corners, so the edges stay crisp.
  const darts = new Darts(90, 0.8);
  for (const [radius, tries, margin] of [
    [37, 5000, 0.92],
    [29, 9000, 0.9],
    [22, 14000, 0.86],
    [15, 22000, 0.8],
    [10, 22000, 0.75],
  ] as const)
    for (let i = 0; i < tries; i++) {
      const [x, y] = [150 + random() * 710, 130 + random() * 750];
      const { piece, edge } = field.at(x, y);
      const caret = piece === PIECES.caret;
      if (piece < 0 || edge < radius * (caret ? 0.4 : margin) || (caret && radius > 11)) continue;
      darts.add(x, y, radius);
    }
  // Partner each place in the mark with one in the bunch on the same side, so the drift reads as one
  // turning movement instead of a crossing swarm.
  const targets = darts.points.map((p) => ({ ...p, angle: Math.atan2(p.y - 505, p.x - 505) }));
  targets.sort((a, b) => a.angle - b.angle);
  const slots = targets.map((_, i) => {
    const r = Math.sqrt((i + 0.5) / targets.length) * BUNCH_RADIUS;
    const a = i * 2.39996;
    return { r, angle: Math.atan2(Math.sin(a), Math.cos(a)) };
  });
  slots.sort((a, b) => a.angle - b.angle);
  const sector = 14;
  for (let s = 0; s < targets.length; s += sector) {
    const ts = targets.slice(s, s + sector);
    const ss = slots.slice(s, s + sector).sort((a, b) => a.r - b.r);
    ts.sort((a, b) => Math.hypot(a.x - 505, a.y - 505) - Math.hypot(b.x - 505, b.y - 505));
    ts.forEach((t, i) => {
      const slot = ss[i];
      if (slot) flower(garden, t, slot, random);
    });
  }
}

function flower(
  garden: Garden,
  t: { x: number; y: number; r: number },
  slot: { r: number; angle: number },
  random: Random,
) {
  const piece = Math.max(0, look(t.x, t.y).piece);
  const small = t.r < 16;
  const mound = 1 - (slot.r / BUNCH_RADIUS) ** 2;
  const head: Vec3 = [
    Math.cos(slot.angle) * slot.r,
    0.7 + mound * 1.75 + (random() - 0.5) * 0.45 + (small ? 0.22 : 0),
    Math.sin(slot.angle) * slot.r,
  ];
  const size = (t.r / 100) * (piece === PIECES.caret ? 1.35 : 1.12);
  const kind =
    piece === PIECES.caret
      ? "daisy"
      : small
        ? pick(["daisy", "poppy", "gerbera"] as const, random)
        : pick(["gerbera", "gerbera", "dahlia", "dahlia", "poppy"] as const, random);
  const caret = piece === PIECES.caret;
  garden[kind].push({
    from: head,
    // Alternating heights let neighbours overlap like real flowers instead of cutting through.
    to: [world(t.x, 0), 0.1 + random() * 0.14 + (caret ? 0.12 : 0), world(t.y, 1)],
    order: Math.min(1, (slot.r / BUNCH_RADIUS) * 0.55 + random() * 0.45),
    size: [size, size, size],
    yaw: random() * 6.28,
    tilt: [(random() - 0.5) * 0.34, (random() - 0.5) * 0.34],
    arrive: (slot.r / BUNCH_RADIUS) * 0.6 + random() * 0.4,
    leave: fronts.fall(t.x, t.y) * 0.9 + random() * 0.1,
    colour: vary(pick(FLOWER_TONES[piece] ?? AMBER, random), 0.22, random),
    gloss: 0.06,
    second: kind === "poppy" ? UMBER : GOLD,
  });
  const root: Vec3 = [head[0] * 0.55, 0, head[2] * 0.55];
  const going = Math.min(1, (slot.r / BUNCH_RADIUS) * 0.6 + random() * 0.3);
  garden.stems.push({
    from: head,
    to: root,
    size: [0.024 + size * 0.03, 1, 1],
    arrive: 0,
    leave: going,
    colour: vary(STEM, 0.3, random),
  });
  if (random() < 0.85) {
    const a = slot.angle + (random() - 0.5) * 1.2;
    const r = slot.r * (0.55 + random() * 0.4);
    const length = 0.5 + random() * 0.4;
    garden.bedLeaves.push({
      to: [Math.cos(a) * r, head[1] * (0.1 + random() * 0.6), Math.sin(a) * r],
      size: [length, length, length],
      yaw: Math.PI / 2 - a + (random() - 0.5),
      tilt: [0.45 + random() * 0.6, 0],
      arrive: random() * 0.5,
      leave: going,
      colour: vary(pick(LEAF_TONES[random() < 0.6 ? 2 : 1] ?? [], random), 0.25, random),
      gloss: 0.12,
      second: linear(0xb9d68a),
    });
  }
}

function leaves(garden: Garden, field: Field, random: Random) {
  const darts = new Darts(24, 1);
  for (let i = 0; i < 90000; i++) {
    const [x, y] = [150 + random() * 710, 130 + random() * 750];
    const { piece, edge } = field.at(x, y);
    if (piece < 0 || piece === PIECES.caret || edge < 1) continue;
    if (!darts.add(x, y, edge < 16 ? 4.6 : 7.4)) continue;
    // Leaves lie along the edge near it, so none pokes out, and fan freely inside.
    const e = 6;
    const slope = Math.atan2(
      signed(field, x, y + e) - signed(field, x, y - e),
      signed(field, x + e, y) - signed(field, x - e, y),
    );
    const along = slope + (random() < 0.5 ? 1 : -1) * (Math.PI / 2 - 0.35);
    const inward = Math.min(1, edge / 45);
    const angle = along + (random() - 0.5) * (0.4 + inward * 2.2);
    let length = (30 + inward * 28) * (0.8 + random() * 0.45);
    for (let k = 0; k < 5; k++) {
      const tip = field.at(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
      if (tip.piece === piece) break;
      length *= 0.72;
    }
    if (length < 9) continue;
    const size = length / 100;
    garden.leaves.push({
      to: [world(x, 0), 0.06 + random() * 0.24, world(y, 1)],
      size: [size * 1.25, size, size],
      yaw: Math.PI / 2 - angle,
      tilt: [0.08 + random() * 0.4, 0],
      arrive: fronts.fall(x, y) * 0.85 + random() * 0.15,
      leave: fronts.ring(x, y) * 0.9 + random() * 0.1,
      colour: vary(pick(LEAF_TONES[piece] ?? [], random), 0.35, random),
      gloss: 0.16,
      second: linear(piece === PIECES.fold ? 0x5c9a5a : 0xdcebaa),
    });
  }
}

const signed = (field: Field, x: number, y: number) => {
  const { piece, edge } = field.at(x, y);
  return piece < 0 ? -edge : edge;
};

function grass(garden: Garden, field: Field, random: Random) {
  const step = 5.1;
  for (let y = 150; y < 856; y += step)
    for (let x = 170; x < 840; x += step) {
      const [px, py] = [x + (random() - 0.5) * step * 1.5, y + (random() - 0.5) * step * 1.5];
      const { piece, edge } = field.at(px, py);
      // Mown clear round the caret, where daisies grow, and along the seams between the pieces.
      if (piece < 0 || edge < 2.2) continue;
      if (piece === PIECES.caret) {
        if (random() < 0.24) daisyInGrass(garden, px, py, random);
        continue;
      }
      const height = (0.3 + random() * 0.24) * (piece === PIECES.left ? 1.12 : 1);
      const a = random() * 6.28;
      const lean = 0.2 + random() * 0.45;
      garden.grass.push({
        to: [world(px, 0), 0, world(py, 1)],
        size: [0.05 + random() * 0.03, height, 1],
        yaw: random() * 3.14,
        tilt: [Math.cos(a) * lean, Math.sin(a) * lean],
        arrive: fronts.ring(px, py) * 0.9 + random() * 0.1,
        leave: fronts.sweep(px, py) * 0.95 + random() * 0.05,
        colour: vary(pick(GRASS_TONES[piece] ?? [], random), 0.4, random),
        second: linear(
          piece === PIECES.fold ? 0x0c2a12 : piece === PIECES.mid ? 0x15401a : 0x2f6420,
        ),
      });
    }
}

function daisyInGrass(garden: Garden, x: number, y: number, random: Random) {
  const size = 0.1 + random() * 0.06;
  garden.meadow.push({
    to: [world(x, 0), 0.16 + random() * 0.12, world(y, 1)],
    size: [size, size, size],
    yaw: random() * 6.28,
    tilt: [(random() - 0.5) * 0.4, (random() - 0.5) * 0.4],
    arrive: random() * 0.4,
    leave: random() * 0.5,
    colour: pick(CREAM, random),
    second: GOLD,
  });
}

/** What the finished mark keeps of the garden: flowers growing round two of its corners. */
function garland(garden: Garden, random: Random) {
  const darts = new Darts(90, 0.72);
  for (const [cx, cy, spread, tries] of [
    [268, 795, 165, 2600],
    [846, 330, 135, 2200],
  ] as const)
    for (let i = 0; i < tries; i++) {
      const a = random() * 6.28;
      const d = Math.sqrt(random()) * spread;
      const [x, y] = [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
      const { piece, edge } = look(x, y);
      const r = (1 - d / spread) * 24 + 8 + random() * 6;
      if (piece >= 0 || edge < r * 0.15 || edge > 95 || !darts.add(x, y, r)) continue;
      const size = (r / 100) * 1.1;
      const kind = pick([0, 1, 1, 2, 2, r < 18 ? 4 : 1], random);
      (random() < 0.45 ? garden.garlandDahlias : garden.garland).push({
        to: [world(x, 0), 0.05 + random() * 0.1, world(y, 1)],
        size: [size, size, size],
        yaw: random() * 6.28,
        tilt: [(random() - 0.5) * 0.5, (random() - 0.5) * 0.5],
        arrive: (d / spread) * 0.7 + random() * 0.3,
        colour: vary(pick(FLOWER_TONES[kind] ?? AMBER, random), 0.2, random),
        gloss: 0.06,
        second: GOLD,
      });
      for (let k = 0; k < 2; k++) {
        const la = Math.atan2(y - cy, x - cx) + (random() - 0.5) * 2.4;
        const length = 0.3 + random() * 0.28;
        const tip = look(x + Math.cos(la) * length * 90, y + Math.sin(la) * length * 90);
        if (tip.piece >= 0) continue;
        garden.garlandLeaves.push({
          to: [world(x, 0), 0.03 + random() * 0.05, world(y, 1)],
          size: [length * 1.2, length, length],
          yaw: Math.PI / 2 - la,
          tilt: [0.05 + random() * 0.25, 0],
          arrive: (d / spread) * 0.6 + random() * 0.2,
          colour: vary(pick(LEAF_TONES[pick([0, 2, 3], random)] ?? [], random), 0.3, random),
          gloss: 0.16,
          second: linear(0xb9d68a),
        });
      }
    }
}
