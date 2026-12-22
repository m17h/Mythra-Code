import type { Mesh, Vec3 } from "./gl.ts";

/** Flat ribbons along polylines, for STRIP_VERTEX: a position, then along, across, length, when. */
export const STRIP_LAYOUT = [3, 4, 4] as const;

export class Strips {
  readonly #vertices: number[] = [];
  readonly #indexes: number[] = [];

  /** `when` is where on the front it starts to draw; -1 draws it exactly with the front. */
  add(line: readonly Vec3[], width: number, colour: Vec3, when: number, copper = false) {
    const base = this.#vertices.length / 11;
    const lengths = [0];
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1] as Vec3, line[i] as Vec3];
      lengths.push((lengths[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[2] - a[2]));
    }
    const total = lengths.at(-1) || 1;
    line.forEach((p, i) => {
      const a = line[Math.max(0, i - 1)] as Vec3;
      const c = line[Math.min(line.length - 1, i + 1)] as Vec3;
      const unit = (f: Vec3, t: Vec3): [number, number] => {
        const l = Math.hypot(t[0] - f[0], t[2] - f[2]) || 1;
        return [(t[0] - f[0]) / l, (t[2] - f[2]) / l];
      };
      const d1 = i > 0 ? unit(a, p) : unit(p, c);
      const d2 = i < line.length - 1 ? unit(p, c) : d1;
      const k = width / 2 / Math.max(0.4, (1 + d1[0] * d2[0] + d1[1] * d2[1]) / 2);
      const [nx, nz] = [(-(d1[1] + d2[1]) / 2) * k, ((d1[0] + d2[0]) / 2) * k];
      for (const side of [-1, 1])
        this.#vertices.push(
          ...[p[0] + nx * side, p[1], p[2] + nz * side],
          ...[lengths[i] ?? 0, side, total, when],
          ...colour,
          copper ? 1 : 0,
        );
      if (i > 0) {
        const j = base + i * 2;
        this.#indexes.push(j - 2, j - 1, j, j, j - 1, j + 1);
      }
    });
  }

  mesh(): Mesh {
    return {
      vertices: new Float32Array(this.#vertices),
      indexes: new Uint32Array(this.#indexes),
    };
  }
}
