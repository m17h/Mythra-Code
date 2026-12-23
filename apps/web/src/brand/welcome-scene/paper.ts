import type { Vec3 } from "./gl.ts";
import { onPaper, type Sheet } from "./hero.ts";

/** A place on the paper: across and up, half the picture's height being 1. */
export type Spot = readonly [x: number, y: number];

const CELL = 1 / 220;
const [WIDE, HIGH] = [1.5, 1.1];
const COLUMNS = Math.ceil((WIDE * 2) / CELL);
const ROWS = Math.ceil((HIGH * 2) / CELL);
/** How much further than what's in front a line may be and still count as on it. */
const SLACK = 0.004;

/** What is in front at each place on the paper, so no line is drawn through a petal that covers it. */
export class Covered {
  readonly #far = new Float32Array(COLUMNS * ROWS).fill(Number.POSITIVE_INFINITY);
  readonly #who = new Int8Array(COLUMNS * ROWS).fill(-1);
  readonly #sheets: Sheet[] = [];

  /** Lays a sheet down and returns its number. */
  lay(sheet: Sheet, nu: number, nv: number): number {
    const who = this.#sheets.push(sheet) - 1;
    const at = (i: number, j: number) => onPaper(sheet(i / nu, j / nv));
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
        this.#fill(a, b, c, who);
        this.#fill(a, c, d, who);
      }
    return who;
  }

  #fill(a: Vec3, b: Vec3, c: Vec3, who: number) {
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(area) < 1e-9) return;
    const span = (axis: 0 | 1, half: number, cells: number) => [
      Math.max(0, Math.ceil((Math.min(a[axis], b[axis], c[axis]) + half) / CELL - 0.5)),
      Math.min(cells - 1, Math.floor((Math.max(a[axis], b[axis], c[axis]) + half) / CELL - 0.5)),
    ];
    const [x0 = 0, x1 = 0] = span(0, WIDE, COLUMNS);
    const [y0 = 0, y1 = 0] = span(1, HIGH, ROWS);
    for (let j = y0; j <= y1; j++)
      for (let i = x0; i <= x1; i++) {
        const [x, y] = [(i + 0.5) * CELL - WIDE, (j + 0.5) * CELL - HIGH];
        const v = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / area;
        const w = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / area;
        if (v < 0 || w < 0 || v + w > 1) continue;
        const far = a[2] + (b[2] - a[2]) * v + (c[2] - a[2]) * w;
        const k = j * COLUMNS + i;
        if (far >= (this.#far[k] ?? 0)) continue;
        this.#far[k] = far;
        this.#who[k] = who;
      }
  }

  /** Nothing but sheet `who` is here. */
  free(who: number, [x, y]: Spot): boolean {
    const there = this.#who[this.#cell(x, y)] ?? -1;
    return there < 0 || there === who;
  }

  #cell(x: number, y: number): number {
    const [i, j] = [Math.floor((x + WIDE) / CELL), Math.floor((y + HIGH) / CELL)];
    return i < 0 || j < 0 || i >= COLUMNS || j >= ROWS ? -1 : j * COLUMNS + i;
  }

  /** The parts of a line over sheet `who` (u, v by v from 0 to 1) that nothing covers. */
  seen(who: number, line: (f: number) => readonly [u: number, v: number], steps: number): Spot[][] {
    const sheet = this.#sheets[who] as Sheet;
    const runs: Spot[][] = [];
    let run: Spot[] | null = null;
    for (let i = 0; i <= steps; i++) {
      const [x, y, far] = onPaper(sheet(...line(i / steps)));
      const k = this.#cell(x, y);
      if (this.#who[k] === who || far < (this.#far[k] ?? Number.POSITIVE_INFINITY) + SLACK) {
        if (!run) {
          run = [];
          runs.push(run);
        }
        run.push([x, y]);
      } else run = null;
    }
    return runs.filter((r) => r.length > 2);
  }
}
