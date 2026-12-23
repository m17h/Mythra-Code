import { LENS, linear, type Mesh, type Vec3 } from "./gl.ts";
import { onPaper, type Shapes } from "./hero.ts";
import { seeded } from "./mark.ts";
import { Covered, type Spot } from "./paper.ts";
import { DRAWN } from "./timeline.ts";

/**
 * A drawing: every pencil line as a ribbon on the paper that knows when it's drawn, and where each
 * pencil is meanwhile. All of it is laid out once, from the flower's own shapes (hero.ts).
 */
export type PencilName = keyof typeof DRAWN;
/** A pencil's point over time: seconds, across, up, and how far it's off the paper. */
export type Track = readonly (readonly [t: number, x: number, y: number, lift: number])[];

/** Across, up; which side of the line, when it's drawn; the pencil's colour (graphite: x < 0), how hard. */
export const RIBBON_LAYOUT = [2, 2, 4] as const;

interface Line {
  spots: Spot[];
  width: number;
  /** How hard it presses, 0..1: how much of the paper's tooth it covers. */
  press: number;
  ink: Vec3;
}

const GRAPHITE: Vec3 = [-1, 0, 0];
const srgb = (hex: number): Vec3 => [
  ((hex >> 16) & 255) / 255,
  ((hex >> 8) & 255) / 255,
  (hex & 255) / 255,
];
const INKS = {
  coral: srgb(0xf0502a),
  orange: srgb(0xff7d3c),
  green: srgb(0x4b9140),
  lime: srgb(0x86b84a),
  wine: srgb(0x9c1f24),
  umber: srgb(0x43160f),
};
/** The paint on each pencil. */
export const PAINT: Record<PencilName, { body: Vec3; lead: Vec3 }> = {
  graphite: { body: linear(0xf0aa2c), lead: linear(0x3a3a40) },
  coral: { body: linear(0xf0502a), lead: linear(0xf0502a) },
  green: { body: linear(0x3f9a45), lead: linear(0x3f9a45) },
  wine: { body: linear(0xa61f30), lead: linear(0x9c1f24) },
};

/** Slower at both ends, as a hand draws: when the line is at `f` of its length, 0..1. */
const pace = (f: number) => f + 0.09 * Math.sin(2 * Math.PI * f);
const length = (spots: readonly Spot[]) =>
  spots.reduce((sum, p, i) => {
    const q = spots[i - 1] ?? p;
    return sum + Math.hypot(p[0] - q[0], p[1] - q[1]);
  }, 0);

class Drawing {
  readonly vertices: number[] = [];
  readonly indexes: number[] = [];

  /** One line as a ribbon, thinner at its ends, drawn from `from` to `to`. Returns its times. */
  line({ spots, width, press, ink }: Line, from: number, to: number): number[] {
    const base = this.vertices.length / 8;
    const total = length(spots) || 1;
    let gone = 0;
    return spots.map((p, i) => {
      const [a, c] = [spots[i - 1] ?? p, spots[i + 1] ?? p];
      gone += Math.hypot(p[0] - a[0], p[1] - a[1]);
      const f = gone / total;
      const t = from + (to - from) * pace(f);
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      const thick = (width / 2) * (0.45 + 0.55 * Math.min(1, Math.min(f, 1 - f) * 7));
      const [nx, ny] = [(-(c[1] - a[1]) / l) * thick, ((c[0] - a[0]) / l) * thick];
      const hard = press * (0.6 + 0.4 * Math.min(1, Math.min(f, 1 - f) * 5));
      for (const side of [-1, 1])
        this.vertices.push(p[0] + nx * side, p[1] + ny * side, side, t, ...ink, hard);
      if (i > 0) {
        const j = base + i * 2;
        this.indexes.push(j - 2, j - 1, j, j, j - 1, j + 1);
      }
      return t;
    });
  }

  /** Line after line, the pencil hopping between them. */
  trace(lines: readonly Line[], [from, to]: readonly [number, number]): Track {
    const hops = lines.map((it, i) => {
      const [a, b] = [lines[i - 1]?.spots.at(-1), it.spots[0]];
      return a && b ? 0.05 + Math.hypot(a[0] - b[0], a[1] - b[1]) * 0.5 : 0;
    });
    // The faint ones are loose and quick.
    const cost = lines.map((it) => 0.08 + length(it.spots) * (it.press < 0.6 ? 0.5 : 1));
    const scale = (to - from) / [...hops, ...cost].reduce((a, b) => a + b, 0);
    const track: [number, number, number, number][] = [];
    let t = from;
    lines.forEach((it, i) => {
      const [hop, spend] = [(hops[i] ?? 0) * scale, (cost[i] ?? 0) * scale];
      const [a, b] = [lines[i - 1]?.spots.at(-1), it.spots[0]];
      if (a && b) track.push([t + hop / 2, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.035]);
      const times = this.line(it, t + hop, t + hop + spend);
      it.spots.forEach((p, k) => {
        track.push([times[k] ?? t, p[0], p[1], 0]);
      });
      t += hop + spend;
    });
    return track;
  }

  /** Areas filled one after another: the lines come up where the pencil sweeps to and fro. */
  shade(areas: readonly Area[], [from, to]: readonly [number, number]): Track {
    const cost = areas.map((it) => 0.12 + it.lines.reduce((sum, l) => sum + length(l.spots), 0));
    const scale = (to - from) / cost.reduce((a, b) => a + b, 0);
    const track: [number, number, number, number][] = [];
    let t = from;
    areas.forEach((area, i) => {
      const spend = (cost[i] ?? 0) * scale;
      const n = area.lines.length;
      area.lines.forEach((it, k) => {
        const at = t + (k / n) * spend * 0.86;
        this.line(it, at, at + spend * 0.14);
      });
      const sweeps = Math.max(1, Math.round(spend * 7));
      const steps = Math.ceil(spend * 120);
      for (let s = 0; s < steps; s++) {
        const f = (s + 0.5) / steps;
        const line = area.lines[Math.min(n - 1, Math.floor(f * n))]?.spots ?? [];
        const g = 0.5 - 0.42 * Math.cos(f * sweeps * 2 * Math.PI);
        const p = line[Math.round(g * (line.length - 1))];
        // Neighbouring lines end at different places, so the hand takes the middle way.
        if (p) track.push([t + f * spend, p[0], p[1], 0]);
      }
      t += spend;
    });
    return smooth(track);
  }
}

interface Area {
  lines: Line[];
}

function smooth(track: [number, number, number, number][]): Track {
  const reach = 5;
  return track.map(([t], i) => {
    const near = track.slice(Math.max(0, i - reach), i + reach + 1);
    const mean = (k: 1 | 2) => near.reduce((sum, p) => sum + p[k], 0) / near.length;
    return [t, mean(1), mean(2), 0];
  });
}

export interface Sketch {
  ribbons: Mesh;
  tracks: Record<PencilName, Track>;
}

/** Before the scene starts: a drawing of the film is there whole. */
const DONE = [-99, -99] as const;
const WHOLE = { graphite: DONE, coral: DONE, green: DONE, wine: DONE };

/**
 * One drawing. `hand` is whose: each number wavers and hatches its own way, so no two drawings have
 * the same lines. `whole` is for the film: finished, and cleaned of the first loose circle.
 * It pauses often, so a drawing can be laid out a little in each frame.
 */
export function* drawSketch(
  hero: Shapes,
  hand: number,
  whole = false,
): Generator<undefined, Sketch> {
  const times = whole ? WHOLE : DRAWN;
  const random = seeded(hand);
  /** The film's lines run just inside each edge, so the real flower, which has nothing outside, keeps them. */
  const within = whole ? 0.022 : 0;
  const paper = new Covered();
  const petals: number[] = [];
  for (const sheet of hero.petals) {
    petals.push(paper.lay(sheet, 24, 18));
    yield;
  }
  const eye = paper.lay(hero.eye, 6, 24);
  const leaves = hero.leaves.map((sheet) => paper.lay(sheet, 24, 12));
  const tube = paper.lay(hero.tube, 40, 12);
  // The upper three petals lie in front, so they're drawn first, as anyone would.
  const inOrder = [...petals.slice(3), ...petals.slice(0, 3)];

  /** A hand is never quite steady: a slow drift, a few thousandths of the picture. */
  const byHand = (spots: Spot[], by = 0.0028): Spot[] => {
    const [a, b, c] = [random() * 6, random() * 6, 5 + random() * 4];
    return spots.map(([x, y]) => [
      x + Math.sin(y * c + x * 7 + a) * by,
      y + Math.sin(x * c - y * 6 + b) * by,
    ]);
  };
  const pencil = (runs: Spot[][], width: number, press: number, ink = GRAPHITE): Line[] =>
    runs.map((spots) => ({ spots: byHand(spots), width, press, ink }));

  const drawing = new Drawing();
  yield;
  const graphite = drawing.trace(outline(), times.graphite);
  const fills: Area[] = [];
  for (const who of inOrder) {
    yield;
    fills.push(petalFill(who));
  }
  const coral = drawing.shade(fills, times.coral);
  yield;
  const green = drawing.shade(greens(), times.green);
  yield;
  const wine = drawing.shade(depths(), times.wine);
  const ribbons = {
    vertices: new Float32Array(drawing.vertices),
    indexes: new Uint32Array(drawing.indexes),
  };
  return { ribbons, tracks: { graphite, coral, green, wine } };

  function guide(): Line {
    // First, faintly, where the flower will be.
    const loose: Spot[] = [];
    const rim = [0, 1, 2, 3, 4, 5].map((k) => onPaper((hero.petals[k] ?? hero.eye)(0.96, 0.5)));
    const middle = [0, 1].map((i) => rim.reduce((sum, p) => sum + (p[i] ?? 0), 0) / 6);
    const [cx = 0, cy = 0] = middle;
    const [rx, ry] = [0, 1].map((i) =>
      Math.sqrt(rim.reduce((sum, p) => sum + ((p[i] ?? 0) - (middle[i] ?? 0)) ** 2, 0) / 3),
    ) as [number, number];
    for (let i = 0; i <= 90; i++) {
      const a = 2.2 - (i / 90) * 6.7;
      const k = 1.02 + 0.035 * Math.sin(i * 0.11);
      loose.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
    }
    return { spots: loose, width: 0.0055, press: 0.45, ink: GRAPHITE };
  }

  function outline(): Line[] {
    const lines: Line[] = whole ? [] : [guide()];
    for (const who of inOrder) {
      const edge = (f: number): readonly [number, number] =>
        f < 0.5 ? [0.1 + f * 1.8, within] : [1.9 - f * 1.8, 1 - within];
      lines.push(...pencil(paper.seen(who, edge, 110), 0.0095, 0.95));
      if (who < 3) continue;
      const reach = 0.42 + random() * 0.25;
      lines.push(
        ...pencil(
          paper.seen(who, (f) => [0.2 + f * reach, 0.48 + f * 0.03], 24),
          0.005,
          0.5,
        ),
      );
    }
    lines.push(
      ...pencil(
        paper.seen(eye, (f) => [0.05, f * 1.06], 44),
        0.0085,
        0.9,
      ),
    );

    lines.push(
      ...pencil([stemLine(within * 6 - 1), stemLine(1 - within * 6).reverse()], 0.0095, 0.9),
    );
    for (const who of leaves) {
      const round = (f: number): readonly [number, number] =>
        f < 0.5 ? [f * 2, within] : [2 - f * 2, 1 - within];
      lines.push(...pencil(paper.seen(who, round, 90), 0.0095, 0.92));
      lines.push(
        ...pencil(
          paper.seen(who, (f) => [0.03 + f * 0.9, 0.5], 30),
          0.006,
          0.7,
        ),
      );
    }
    return lines;
  }

  /** The stem's edge (-1, 1) or anywhere between, down to where the drawing trails off. */
  function stemLine(side: number, from = 0, to = 1): Spot[] {
    const spots: Spot[] = [];
    for (let i = 0; i <= 60; i++) {
      const u = 0.985 - (from + (i / 60) * (to - from)) * 0.6;
      const [a, b] = [hero.stem(u), hero.stem(u - 0.01)];
      const [p, q] = [onPaper(a.at), onPaper(b.at)];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const r = (a.radius / (p[2] * LENS)) * side;
      const spot: Spot = [p[0] - ((q[1] - p[1]) / l) * r, p[1] + ((q[0] - p[0]) / l) * r];
      if (paper.free(tube, spot)) spots.push(spot);
    }
    return spots;
  }

  function petalFill(who: number): Area {
    const lines: Line[] = [];
    const rows = 17;
    // First a broad, light layer, then the strokes over it.
    for (let i = 0; i < 7; i++)
      lines.push(
        ...pencil(
          paper.seen(who, (f) => [0.02 + f * 0.95, 0.12 + i * 0.127], 26),
          0.08,
          0.34,
          INKS.coral,
        ),
      );
    for (let i = 0; i < rows; i++) {
      const v = 0.03 + ((i + random() * 0.5) / rows) * 0.94;
      const [a, b] = [0.02 + random() * 0.08, 0.93 + random() * 0.06];
      const turn = i % 2 ? (f: number) => 1 - f : (f: number) => f;
      const runs = paper.seen(who, (f) => [a + (b - a) * turn(f), v], 26);
      lines.push(...pencil(runs, 0.038, 0.55 + random() * 0.35, INKS.coral));
      // A lighter pass over the tips.
      if (i % 3 === 1)
        lines.push(
          ...pencil(
            paper.seen(who, (f) => [0.62 + f * 0.34, v], 12),
            0.022,
            0.5,
            INKS.orange,
          ),
        );
    }
    return { lines };
  }

  function greens(): Area[] {
    const stem: Line[] = [-0.6, 0.1, 0.65, -0.2].flatMap((side, i) =>
      pencil([stemLine(side, i * 0.02, 1 - (i % 3) * 0.05)], 0.02, 0.72, INKS.green),
    );
    const areas = leaves.map((who): Area => {
      const lines = [0.2, 0.4, 0.6, 0.8].flatMap((v) =>
        pencil(
          paper.seen(who, (f) => [0.03 + f * 0.94, v], 26),
          0.11,
          0.34,
          INKS.green,
        ),
      );
      for (const half of [0, 1])
        for (let i = 0; i < 22; i++) {
          // Along the veins: out from the rib and on towards the tip.
          const u = 0.02 + (i / 22) * 0.86;
          const reach = 0.16 + random() * 0.05;
          const runs = paper.seen(
            who,
            (f) => [Math.min(0.99, u + f * reach), 0.5 + (half ? f : -f) * 0.49],
            16,
          );
          const ink = i % 4 === 3 ? INKS.lime : INKS.green;
          lines.push(...pencil(runs, 0.038, 0.6 + random() * 0.3, ink));
        }
      return { lines };
    });
    return [{ lines: stem }, ...areas];
  }

  /** The dark that gives it depth: down in the petals, and the eye. */
  function depths(): Area[] {
    const areas = inOrder.map((who): Area => {
      const lines: Line[] = [];
      for (let i = 0; i < 9; i++) {
        const v = 0.08 + ((i + random() * 0.6) / 9) * 0.84;
        const reach = 0.22 + random() * 0.24;
        lines.push(
          ...pencil(
            paper.seen(who, (f) => [0.01 + f * reach, v], 16),
            0.028,
            0.75,
            INKS.wine,
          ),
        );
      }
      return { lines };
    });
    const middle: Line[] = [];
    for (let i = 0; i < 9; i++)
      middle.push(
        ...pencil(
          paper.seen(eye, (f) => [0.04 + f * 0.92, i / 9 + f * 0.2], 12),
          0.03,
          0.95,
          INKS.umber,
        ),
      );
    return [...areas, { lines: middle }];
  }
}
