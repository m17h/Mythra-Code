import { program, type Vec3 } from "./gl.ts";
import { GROUND_VERTEX } from "./shaders.ts";
import { DROPS, HITS, STEP_FRAGMENT, WATER_FRAGMENT } from "./water-shaders.ts";

/** CSS pixels, up from the bottom left: as the shaders count. */
export type Point = readonly [x: number, y: number];

export interface Hit {
  at: Point;
  hard: number;
  wide: number;
}
export interface Drop {
  at: Point;
  size: number;
  high: number;
}
/** What moves the water in one step. */
export interface Push {
  dt: number;
  drag: number;
  stick: { from: Point; to: Point; hard: number } | null;
  hits: readonly Hit[];
}
/** What the water looks like in one frame. Each share is 0..1. */
export interface Sight {
  dark: boolean;
  /** How much is left of the waves, of the water's own colour, and of the words. */
  waves: number;
  depth: number;
  words: number;
  /** The click's first ring, which washes the words away. */
  ring: { at: Point; far: number } | null;
  drops: readonly Drop[];
}
/** The words under the water: a picture of them, and the corner of the window it belongs at. */
export interface Words {
  picture: HTMLCanvasElement;
  at: Point;
  size: Point;
  ink: Vec3;
}

export interface Water {
  /** For a window this big, in CSS pixels. The water is still again. */
  fit(width: number, height: number): void;
  still(): void;
  step(push: Push): void;
  /** Takes what's on the canvas as the paper under the water. */
  takePaper(width: number, height: number): void;
  setWords(words: Words): void;
  draw(width: number, height: number, sight: Sight): void;
  dispose(): void;
}

/** A point of the field is this many CSS pixels, or more in a window too big for it. */
const CELL = 4;
const MOST = 720;
/** How far the field goes on past each edge of the window, in points. */
const MARGIN = 16;
/** How fast waves run, in CSS pixels a second. A step can't be longer than LONGEST, or they'd blow up. */
export const WAVE_SPEED = 280;
export const LONGEST = 1 / 120;
const THICK = 0.012;
const STICK_WIDE = 11;
/** The texture units after the scene's own. */
const [FIELD, PAPER, WORDS] = [5, 6, 7];

/** Null where the graphics card can't draw into a field of numbers: the prompt then lies on dry paper. */
export function buildWater(gl: WebGL2RenderingContext): Water | null {
  if (!gl.getExtension("EXT_color_buffer_float")) return null;
  const fine = gl.getExtension("OES_texture_float_linear");
  const [format, type] = fine ? [gl.RGBA32F, gl.FLOAT] : [gl.RGBA16F, gl.HALF_FLOAT];
  const stepping = program(gl, GROUND_VERTEX, STEP_FRAGMENT);
  const shown = program(gl, GROUND_VERTEX, WATER_FRAGMENT);
  const blank = gl.createVertexArray();

  const texture = (unit: number) => {
    const made = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return made;
  };
  const bind = (unit: number, what: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, what);
  };
  const paper = texture(PAPER);
  const words = texture(WORDS);
  const side = () => ({ field: texture(FIELD), target: gl.createFramebuffer() });
  let [now, next] = [side(), side()];
  let [wide, high, across, up, cell] = [0, 0, 0, 0, CELL];
  let lying: Words | null = null;

  const still = () => {
    gl.clearColor(0, 0, 0, 0);
    for (const { target } of [now, next]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  const flat = () => {
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(blank);
  };
  const lists = (count: number, of: (i: number) => readonly number[] | undefined) =>
    Array.from({ length: count }, (_, i) => of(i) ?? [0, 0, 0, 0]).flat();

  return {
    still,
    fit(width, height) {
      if (width === wide && height === high) return;
      [wide, high] = [width, height];
      cell = Math.max(CELL, width / MOST, height / MOST);
      across = Math.ceil(width / cell) + MARGIN * 2;
      up = Math.ceil(height / cell) + MARGIN * 2;
      for (const { field, target } of [now, next]) {
        bind(FIELD, field);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, across, up, 0, gl.RGBA, type, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        // biome-ignore format: one call
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, field, 0);
      }
      still();
    },
    step({ dt, drag, stick, hits }) {
      flat();
      stepping.use();
      gl.bindFramebuffer(gl.FRAMEBUFFER, next.target);
      gl.viewport(0, 0, across, up);
      bind(FIELD, now.field);
      gl.uniform1i(stepping.at("uField"), FIELD);
      gl.uniform1f(stepping.at("uCell"), cell);
      gl.uniform1f(stepping.at("uMargin"), MARGIN);
      gl.uniform1f(stepping.at("uDt"), dt);
      gl.uniform1f(stepping.at("uSpeed"), WAVE_SPEED);
      gl.uniform1f(stepping.at("uDrag"), drag);
      gl.uniform1f(stepping.at("uThick"), THICK * (dt / LONGEST));
      gl.uniform4fv(stepping.at("uStick"), stick ? [...stick.from, ...stick.to] : [0, 0, 0, 0]);
      gl.uniform2f(stepping.at("uStir"), stick ? stick.hard * dt : 0, STICK_WIDE);
      const hit = (i: number) => {
        const one = hits[i];
        return one && [...one.at, one.hard * dt, one.wide];
      };
      gl.uniform4fv(stepping.at("uHits"), lists(HITS, hit));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      [now, next] = [next, now];
    },
    takePaper(width, height) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      bind(PAPER, paper);
      gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, width, height, 0);
    },
    setWords(given) {
      lying = given;
      bind(WORDS, words);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, given.picture);
    },
    draw(width, height, { dark, waves, depth, words: read, ring, drops }) {
      flat();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      shown.use();
      bind(FIELD, now.field);
      gl.uniform1i(shown.at("uField"), FIELD);
      gl.uniform1i(shown.at("uPaper"), PAPER);
      gl.uniform1i(shown.at("uWords"), WORDS);
      gl.uniform2f(shown.at("uSize"), wide, high);
      gl.uniform1f(shown.at("uCell"), cell);
      gl.uniform1f(shown.at("uMargin"), MARGIN);
      gl.uniform1f(shown.at("uWaves"), waves);
      gl.uniform1f(shown.at("uDepth"), depth);
      gl.uniform1f(shown.at("uDark"), dark ? 1 : 0);
      const { at, size, ink } = lying ?? { at: [0, 0], size: [1, 1], ink: [0, 0, 0] };
      gl.uniform4fv(shown.at("uLabel"), [...at, ...size]);
      gl.uniform3fv(shown.at("uInk"), ink);
      // Before the hit the ring is a long way short of any word.
      const from = ring ? [...ring.at, ring.far] : [0, 0, -1e5];
      gl.uniform4fv(shown.at("uWash"), [...from, lying ? read : 0]);
      const drop = (i: number) => {
        const one = drops[i];
        return one && [...one.at, one.size, one.high];
      };
      gl.uniform4fv(shown.at("uDrops"), lists(DROPS, drop));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      for (const { field, target } of [now, next]) {
        gl.deleteTexture(field);
        gl.deleteFramebuffer(target);
      }
      gl.deleteTexture(paper);
      gl.deleteTexture(words);
      gl.deleteVertexArray(blank);
      stepping.remove();
      shown.remove();
    },
  };
}
