import { linear, type Mesh, type Vec3 } from "./gl.ts";
import { Darts, fronts, type Instance } from "./instances.ts";
import { type Field, look, PIECES, POLYGONS, type Point, world } from "./mark.ts";
import { SLAB_TOP } from "./meshes.ts";
import { Strips } from "./strips.ts";

/** The drafting table: construction lines, a compass, a rule, a set square, and drawn glyphs. */
const INK = linear(0x4a80d6);
const BRASS = linear(0xd9a441);
const STEEL = linear(0xc7ccd1);
const BOXWOOD = linear(0xe9bf6b);
const GRADUATION = linear(0x4a3015);
const RESIN = linear(0xf08a3c);
const GRAPHITE = linear(0x25272b);

/** The compass stands on the caret and draws this circle. */
export const COMPASS = { x: world(496, 0), z: world(638, 1), radius: 1.72, top: 0.3 } as const;

/** The set square's outline, its right angle at the origin. */
export const SET_SQUARE: readonly Point[] = [
  [0, 0],
  [-2.6, 0],
  [0, -2.6],
];

export interface Drafting {
  lines: Mesh;
  arc: Mesh;
  boxes: Instance[];
  square: Instance[];
  compassBoxes: Instance[];
  compassDrums: Instance[];
  glyphs: Float32Array;
}

export function setTable(field: Field, random: () => number): Drafting {
  const lines = new Strips();
  const ground = 0.006;
  const put = (x: number, y: number, h = ground): Vec3 => [world(x, 0), h, world(y, 1)];

  // Every long edge of the mark runs on past its corners, the way it would be set out on paper.
  POLYGONS.slice(0, 4).forEach((polygon) => {
    polygon.forEach((a, i) => {
      const b = polygon[(i + 1) % polygon.length] as Point;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 105) return;
      const [dx, dy] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      const [before, after] = [70 + random() * 90, 70 + random() * 90];
      const when = random() * 0.8;
      lines.add(
        [put(a[0] - dx * before, a[1] - dy * before), put(b[0] + dx * after, b[1] + dy * after)],
        0.026,
        INK,
        when,
      );
      for (const [x, y] of [a, b])
        lines.add([put(x + dy * 13, y - dx * 13), put(x - dy * 13, y + dx * 13)], 0.026, INK, when);
    });
  });
  const circle = (x: number, y: number, r: number, h: number): Vec3[] =>
    Array.from({ length: 97 }, (_, i) => {
      const a = -(i / 96) * Math.PI * 2;
      return put(x + Math.sin(a) * r, y + Math.cos(a) * r, h);
    });
  lines.add(circle(505, 505, 432, ground), 0.026, INK, 0.1);
  lines.add(circle(505, 505, 446, ground), 0.018, INK, 0.3);
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const [r1, r2] = [432, i % 6 === 0 ? 462 : 446];
    const line = [r1, r2].map((r) => put(505 + Math.cos(a) * r, 505 + Math.sin(a) * r));
    lines.add(line, 0.02, INK, 0.2 + (i / 72) * 0.7);
  }
  const arc = new Strips();
  const [cx, cy] = [COMPASS.x * 100 + 505, COMPASS.z * 100 + 505];
  arc.add(circle(cx, cy, COMPASS.radius * 100, COMPASS.top), 0.032, linear(0xffc766), -1);

  return { lines: lines.mesh(), arc: arc.mesh(), ...tools(), glyphs: glyphs(field, random) };
}

function tools() {
  const boxes: Instance[] = [];
  const slide = (list: Instance[], by: Vec3, more: Omit<Instance, "from">) =>
    list.push({ ...more, from: [more.to[0] + by[0], more.to[1] + by[1], more.to[2] + by[2]] });

  // A boxwood rule up the mark's left side.
  const left: Vec3 = [-5.5, 0, 0.6];
  const rx = world(176, 0) - 0.5;
  slide(boxes, left, { to: [rx, 0.02, 0], size: [0.62, 0.07, 7.6], colour: BOXWOOD, gloss: 0.35 });
  slide(boxes, left, {
    to: [rx - 0.24, 0.02, 0],
    size: [0.05, 0.075, 7.6],
    colour: BRASS,
    gloss: 0.8,
  });
  for (let i = 0; i <= 74; i++) {
    const long = i % 10 === 0 ? 0.26 : i % 5 === 0 ? 0.19 : 0.12;
    slide(boxes, left, {
      to: [rx + 0.31 - long / 2, 0.088, -3.7 + i * 0.1],
      size: [long, 0.004, 0.014],
      colour: GRADUATION,
    });
  }

  // An amber set square under the right-hand corner.
  const square: Instance[] = [];
  slide(square, [4.8, 0, 3.4], {
    to: [3.75, 0.02, 3.55],
    size: [1, 1, 1],
    colour: RESIN,
    gloss: 0.7,
  });

  // The compass, built standing over the origin and turned as one (uModel) as it draws.
  const compassBoxes: Instance[] = [];
  const compassDrums: Instance[] = [];
  const height = 2.5;
  const r = COMPASS.radius;
  const leg = (from: Vec3, to: Vec3, radius: number, colour: Vec3, gloss = 0.8) => {
    const [dx, dy, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    compassDrums.push({
      to: from,
      size: [radius, Math.hypot(dx, dy, dz), radius],
      tilt: [dx / dy, dz / dy],
      colour,
      second: colour,
      gloss,
    });
  };
  const [y0, joint] = [COMPASS.top, COMPASS.top + height];
  const apex: Vec3 = [0, joint, r / 2];
  const along = (f: number, end: number): Vec3 => [0, y0 + height * f, end + (r / 2 - end) * f];
  leg(along(0, 0), along(0.2, 0), 0.022, STEEL);
  leg(along(0.2, 0), apex, 0.062, BRASS);
  leg(along(0, r), along(0.16, r), 0.026, GRAPHITE, 0.3);
  leg(along(0.14, r), along(0.3, r), 0.075, STEEL);
  leg(along(0.3, r), apex, 0.062, BRASS);
  const hinge: Vec3 = [0, joint - 0.12, r / 2];
  compassDrums.push({
    to: hinge,
    size: [0.17, 0.24, 0.17],
    colour: BRASS,
    second: BRASS,
    gloss: 0.9,
  });
  compassDrums.push({
    to: [0, joint + 0.12, r / 2],
    size: [0.055, 0.34, 0.055],
    colour: STEEL,
    second: STEEL,
    gloss: 0.9,
  });
  compassBoxes.push({
    to: [0, y0 + height * 0.52, r / 2],
    size: [0.05, 0.05, r * 0.5],
    colour: STEEL,
    gloss: 0.8,
  });
  return { boxes, square, compassBoxes, compassDrums };
}

function glyphs(field: Field, random: () => number): Float32Array {
  const darts = new Darts(90, 1);
  const out: number[] = [];
  for (const [r, tries] of [
    [30, 1400],
    [21, 2400],
    [14, 3000],
  ] as const)
    for (let i = 0; i < tries; i++) {
      const [x, y] = [160 + random() * 690, 140 + random() * 730];
      const { piece, edge } = field.at(x, y);
      if (piece < 0 || piece === PIECES.caret || edge < r * 0.92 + 9) continue;
      if (!darts.add(x, y, r)) continue;
      const top = (SLAB_TOP[look(x, y).piece] ?? 0.2) + 0.006;
      const at = fronts.drop(x, y);
      out.push(world(x, 0), top, world(y, 1), r / 100);
      out.push(
        Math.floor(random() * 16),
        (random() - 0.5) * 0.5,
        at * 0.85 + random() * 0.15,
        fronts.ring(x, y),
      );
    }
  return new Float32Array(out);
}

/**
 * Sixteen glyphs in a 4 × 4 sheet, drawn as pen strokes so no font is needed: π Σ ∫ √, ∞ θ Δ +,
 * an angle, ×, ÷, =, a wave, { }, λ and a right triangle. Each path is in a 100-unit cell.
 */
const GLYPHS = [
  "M18 34Q26 24 40 26H84M38 27Q37 58 24 78M64 27Q60 66 66 74 72 80 80 72",
  "M76 30V20H24L54 50 24 80H76V70",
  "M70 22Q58 12 52 28L46 72Q42 90 28 80",
  "M14 54L26 48 40 80 58 20H88",
  "M50 50Q34 28 20 38 8 50 20 62 34 72 50 50 66 28 80 38 92 50 80 62 66 72 50 50",
  "M50 14Q28 16 28 50 28 84 50 86 72 84 72 50 72 16 50 14M29 50H71",
  "M50 18L84 80H16Z",
  "M50 20V80M20 50H80",
  "M84 78H16L72 24M42 78Q42 62 32 60",
  "M26 26L74 74M74 26L26 74",
  "M20 50H80M50 27V28M50 72V73",
  "M22 38H78M22 62H78",
  "M12 50Q22 14 34 32 44 46 50 50 56 54 66 68 78 86 88 50",
  "M38 16Q26 18 28 34 30 48 18 50 30 52 28 66 26 82 38 84M62 16Q74 18 72 34 70 48 82 50 70 52 72 66 74 82 62 84",
  "M28 20Q40 16 46 34L72 82M50 44L26 82",
  "M22 22V80H82ZM22 66H36V80",
] as const;

export function glyphSheet(cell = 128): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = cell * 4;
  const pen = canvas.getContext("2d");
  if (!pen) return canvas;
  pen.strokeStyle = "#fff";
  pen.lineCap = pen.lineJoin = "round";
  GLYPHS.forEach((d, i) => {
    pen.setTransform(cell / 100, 0, 0, cell / 100, (i % 4) * cell, Math.floor(i / 4) * cell);
    pen.lineWidth = 6.5;
    pen.stroke(new Path2D(d));
  });
  return canvas;
}
