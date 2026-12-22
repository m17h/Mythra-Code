import { linear, type Mesh, type Vec3 } from "./gl.ts";
import { fronts, type Instance } from "./instances.ts";
import { type Field, PIECES, world } from "./mark.ts";
import { SLAB_TOP } from "./meshes.ts";
import { Strips } from "./strips.ts";

/** The circuit: chips placed where there's room, then copper routed between them on a 45° grid. */
const COPPER = linear(0xe0a63c);
const TIN = linear(0xcfd4d6);
const EPOXY = linear(0x15181a);
const CERAMIC = [0xc9a27a, 0x2a2c30, 0x8c6b4a].map(linear);
const SILK = linear(0xeef3ea);
const LAMP = linear(0xffb347);

const GRID = 12.5;
const DIRECTIONS = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
] as const;

export interface Circuit {
  traces: Mesh;
  boxes: Instance[];
  pads: Instance[];
}

export function etchCircuit(field: Field, random: () => number): Circuit {
  const strips = new Strips();
  const boxes: Instance[] = [];
  const pads: Instance[] = [];
  const taken = new Set<number>();
  const key = (i: number, j: number) => i * 256 + j;
  const top = (piece: number) => (SLAB_TOP[piece] ?? 0.2) + 0.004;
  const when = (x: number, y: number) => fronts.sweep(x, y) * 0.8 + random() * 0.2;

  const reserve = (x: number, y: number, w: number, h: number) => {
    for (let i = Math.floor((x - w / 2) / GRID); i <= Math.ceil((x + w / 2) / GRID); i++)
      for (let j = Math.floor((y - h / 2) / GRID); j <= Math.ceil((y + h / 2) / GRID); j++)
        taken.add(key(i, j));
  };

  const box = (
    x: number,
    y: number,
    y0: number,
    size: Vec3,
    colour: Vec3,
    at: number,
    gloss = 0.3,
    glow = 0,
  ) =>
    boxes.push({
      to: [world(x, 0), y0, world(y, 1)],
      size,
      colour,
      arrive: at,
      leave: at,
      gloss,
      glow,
    });

  const chip = (x: number, y: number, w: number, h: number, piece: number) => {
    const at = when(x, y);
    const base = top(piece);
    reserve(x, y, w + 14, h + 14);
    box(x, y, base + 0.015, [w / 100, 0.1, h / 100], EPOXY, at, 0.5);
    box(x - w * 0.34, y - h * 0.34, base + 0.116, [0.045, 0.002, 0.045], SILK, at);
    box(x + w * 0.06, y + h * 0.1, base + 0.116, [w / 230, 0.002, 0.018], SILK, at);
    box(x - w * 0.02, y + h * 0.24, base + 0.116, [w / 330, 0.002, 0.014], SILK, at);
    for (let p = -w / 2 + 7; p <= w / 2 - 6; p += 9)
      for (const side of [-1, 1])
        box(x + p, y + side * (h / 2 + 4), base, [0.042, 0.045, 0.1], TIN, at, 0.8);
    for (let p = -h / 2 + 7; p <= h / 2 - 6; p += 9)
      for (const side of [-1, 1])
        box(x + side * (w / 2 + 4), y + p, base, [0.1, 0.045, 0.042], TIN, at, 0.8);
  };
  chip(252, 330, 84, 84, PIECES.left);
  chip(528, 730, 56, 56, PIECES.mid);
  chip(768, 470, 72, 100, PIECES.right);
  chip(664, 330, 88, 44, PIECES.fold);
  chip(432, 340, 64, 44, PIECES.left);

  // Small parts and lamps, square to the board.
  for (let n = 0, tries = 0; n < 44 && tries < 4000; tries++) {
    const [x, y] = [
      Math.round((160 + random() * 690) / GRID) * GRID,
      Math.round((140 + random() * 730) / GRID) * GRID,
    ];
    const { piece, edge } = field.at(x, y);
    if (piece < 0 || piece === PIECES.caret || edge < 24) continue;
    if (DIRECTIONS.some(([i, j]) => taken.has(key(x / GRID + i, y / GRID + j)))) continue;
    if (taken.has(key(x / GRID, y / GRID))) continue;
    n++;
    const flat = random() < 0.5;
    const at = when(x, y);
    const [l, w] = [0.17, 0.095];
    reserve(x, y, flat ? 14 : 4, flat ? 4 : 14);
    if (random() < 0.24) {
      box(x, y, top(piece), [0.075, 0.07, 0.075], LAMP, at, 0.4, 1.5);
      continue;
    }
    const body = CERAMIC[Math.floor(random() * CERAMIC.length)] ?? EPOXY;
    box(x, y, top(piece), flat ? [l * 0.62, 0.062, w] : [w, 0.062, l * 0.62], body, at);
    for (const side of [-1, 1])
      box(
        x + (flat ? side * l * 40 : 0),
        y + (flat ? 0 : side * l * 40),
        top(piece),
        flat ? [l * 0.24, 0.066, w * 1.02] : [w * 1.02, 0.066, l * 0.24],
        TIN,
        at,
        0.8,
      );
  }

  const open = (i: number, j: number, piece: number) => {
    if (taken.has(key(i, j))) return false;
    const seen = field.at(i * GRID, j * GRID);
    return seen.piece === piece && seen.edge > 13;
  };
  const pad = (i: number, j: number, piece: number) => {
    const at = when(i * GRID, j * GRID);
    pads.push({
      to: [world(i * GRID, 0), top(piece), world(j * GRID, 1)],
      size: [0.055, 0.014, 0.055],
      colour: COPPER,
      second: COPPER,
      gloss: 0.8,
      arrive: at,
      leave: at,
    });
  };
  for (let tries = 0; tries < 2600; tries++) {
    let [i, j] = [
      Math.floor((160 + random() * 690) / GRID),
      Math.floor((140 + random() * 730) / GRID),
    ];
    const { piece } = field.at(i * GRID, j * GRID);
    if (piece < 0 || piece === PIECES.caret || !open(i, j, piece)) continue;
    let d = Math.floor(random() * 8);
    const cells: [number, number][] = [[i, j]];
    taken.add(key(i, j));
    const limit = 9 + random() * 34;
    while (cells.length < limit) {
      const turns = random() < 0.13 ? [1, -1, 0] : [0, 1, -1];
      if (random() < 0.5) turns.reverse();
      if (random() < 0.85) turns.sort((a, b) => Math.abs(a) - Math.abs(b));
      const turn = turns.find((t) => {
        const [di, dj] = DIRECTIONS[(d + t + 8) % 8] as readonly [number, number];
        // Two traces may not cross on the diagonal either.
        const crossing =
          di !== 0 && dj !== 0 && taken.has(key(i + di, j)) && taken.has(key(i, j + dj));
        return !crossing && open(i + di, j + dj, piece);
      });
      if (turn === undefined) break;
      d = (d + turn + 8) % 8;
      const [di, dj] = DIRECTIONS[d] as readonly [number, number];
      i += di;
      j += dj;
      taken.add(key(i, j));
      cells.push([i, j]);
    }
    const [first, last] = [cells[0], cells.at(-1)];
    if (!first || !last) continue;
    // A stub isn't worth its copper: a few stay as lone vias, the rest give their room back.
    if (cells.length < 5) {
      if (random() < 0.06) pad(first[0], first[1], piece);
      else for (const [a, b] of cells) taken.delete(key(a, b));
      continue;
    }
    pad(first[0], first[1], piece);
    pad(last[0], last[1], piece);
    const line = cells.map(
      ([a, b]): Vec3 => [world(a * GRID, 0), top(piece) + 0.004, world(b * GRID, 1)],
    );
    strips.add(line, 0.042, COPPER, when(first[0] * GRID, first[1] * GRID) * 0.9, true);
  }
  return { traces: strips.mesh(), boxes, pads };
}
