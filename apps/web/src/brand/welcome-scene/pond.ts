import { readColour } from "./colour.ts";
import type { Look } from "./scene.ts";
import {
  buildWater,
  type Drop,
  type Hit,
  LONGEST,
  type Point,
  WAVE_SPEED,
  type Water,
} from "./water.ts";
import { DROPS } from "./water-shaders.ts";

/** The drop falls, its rings run out, and the last of the water is gone: seconds after the click. */
export const FALLS = 0.32;
const RIPPLES = 3.8;
/** With reduced motion there is no drop: the water only fades from the paper. */
const FADES = 0.7;

/** Not stirred for this long, the water is still again and nothing is drawn any more. */
const RESTS = 3;
const CALMS = 0.9;
/** Waves behind the stick die down sooner than the drop's rings, which have the window to cross. */
const [WAKE_DRAG, RING_DRAG] = [1.7, 0.45];
/** The stick lags a little behind the pointer, which smooths the corners of its path. */
const FOLLOWS = 26;
const FASTEST = 1500;
const STIRS = 23000;

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const TURN = Math.PI * 2;

/** What the drop throws up: which way, how far, how big, and for how long. */
const THROWN = Array.from({ length: DROPS - 1 }, (_, i) => {
  const odd = (n: number) => {
    const v = Math.sin((i + 1) * n) * 43758.5453;
    return v - Math.floor(v);
  };
  const turn = ((i + 0.75 * odd(12.9)) / (DROPS - 1)) * TURN;
  return {
    way: [Math.cos(turn), Math.sin(turn)] as const,
    far: 34 + 62 * odd(78.2),
    size: 1.7 + 2.3 * odd(37.7) ** 2,
    flies: 0.3 + 0.2 * odd(51.3),
  };
});

/**
 * The welcome before it starts: still water over the sheet of paper, with the prompt under it. The pointer
 * is a stick drawn through it. `drop` ends it: a drop falls where the user clicked, and once its rings
 * are gone the bare sheet is there, exactly as the scene starts on it.
 */
export interface Pond {
  /** Nothing moves: no frame is needed until `onStir`. */
  still(): boolean;
  over(): boolean;
  step(ms: number): void;
  draw(width: number, height: number, look: Look): void;
  /** The look, the words or the window's size changed: draws the paper and the words afresh. */
  refresh(): void;
  drop(at: Point): void;
  dispose(): void;
}

export interface PondOptions {
  gl: WebGL2RenderingContext;
  host: HTMLElement;
  /** The prompt in the page, which the water shows instead. */
  label: HTMLElement;
  reduced: boolean;
  /** Draws the blank sheet on the canvas. */
  drawPaper: () => void;
  onStir: () => void;
}

export function buildPond(options: PondOptions): Pond | null {
  const { gl, host, label, reduced, drawPaper, onStir } = options;
  const water = buildWater(gl);
  if (!water) return null;
  const size = () => [host.clientWidth, host.clientHeight] as const;
  let stale = true;
  let resting = true;
  let quiet = 0;
  let target: Point | null = null;
  let stick: Point | null = null;
  let hit: Point | null = null;
  let since = 0;

  const move = (event: PointerEvent) => {
    if (hit) return;
    const box = host.getBoundingClientRect();
    target = [event.clientX - box.left, box.bottom - event.clientY];
    stick ??= target;
    quiet = 0;
    resting = false;
    onStir();
  };
  // Back in from another side, it doesn't cut across the pond to get there.
  const leave = () => {
    target = stick = null;
  };
  if (!reduced) {
    window.addEventListener("pointermove", move);
    document.documentElement.addEventListener("pointerleave", leave);
  }

  /** Moves the stick on by `dt`. */
  function stir(dt: number) {
    if (!stick || !target || hit) return null;
    const k = 1 - Math.exp(-FOLLOWS * dt);
    const from = stick;
    const to: Point = [from[0] + (target[0] - from[0]) * k, from[1] + (target[1] - from[1]) * k];
    stick = to;
    const speed = Math.hypot(to[0] - from[0], to[1] - from[1]) / dt;
    if (speed < 1) return null;
    return { from, to, hard: STIRS * Math.sqrt(Math.min(speed, FASTEST) / FASTEST) };
  }

  /** The drop breaks the surface, which swings back up and down a few times: that makes the rings. */
  function hits(at: Point, dt: number): Hit[] {
    const t = since - FALLS;
    if (t < 0) return [];
    const list: Hit[] = [];
    if (t < 1.1)
      list.push({ at, hard: 27000 * Math.cos(t * TURN * 5) * Math.exp(-t * 3), wide: 19 });
    for (const drop of THROWN)
      if (t >= drop.flies && t - dt < drop.flies)
        list.push({ at: landing(at, drop, 1), hard: (drop.size * 22) / dt, wide: 9 });
    return list;
  }

  /** Every drop in the air. */
  function flying(at: Point): Drop[] {
    const left = FALLS - since;
    if (left > 0) {
      // Seen from above, it falls away from the eye, faster and faster.
      const high = 1 - (since / FALLS) ** 2;
      return [{ at, size: (7 + 17 * high) * smooth(since / 0.07), high: 190 * high }];
    }
    return THROWN.filter((drop) => -left < drop.flies).map((drop) => {
      const k = -left / drop.flies;
      const high = 4 * k * (1 - k);
      return { at: landing(at, drop, k), size: drop.size * (1 + 0.7 * high), high: 34 * high };
    });
  }

  return {
    still: () => resting && !hit,
    over: () => !!hit && since >= (reduced ? FADES : FALLS + RIPPLES),
    step(ms) {
      const time = Math.min(ms, 50) / 1000;
      if (time <= 0) return;
      if (reduced) {
        since += time;
        return;
      }
      water.fit(...size());
      const steps = Math.ceil(time / LONGEST);
      const dt = time / steps;
      for (let i = 0; i < steps; i++) {
        if (hit) since += dt;
        const drag = hit && since > FALLS ? RING_DRAG : WAKE_DRAG;
        water.step({ dt, drag, stick: stir(dt), hits: hit ? hits(hit, dt) : [] });
      }
      quiet += time;
      if (hit || quiet < RESTS) return;
      resting = true;
      water.still();
    },
    draw(width, height, look) {
      water.fit(...size());
      if (stale) {
        stale = false;
        drawPaper();
        water.takePaper(width, height);
        lay(water, label, host, width);
      }
      const t = hit ? since - (reduced ? 0 : FALLS) : 0;
      const gone = smooth(reduced ? t / FADES : (t - 1.7) / (RIPPLES - 1.7));
      water.draw(width, height, {
        dark: look.dark,
        waves: hit
          ? 1 - smooth((t - 2.2) / (RIPPLES - 2.2))
          : 1 - smooth((quiet - RESTS + CALMS) / CALMS),
        depth: 1 - gone,
        words: reduced ? 1 - gone : 1,
        ring: hit && !reduced && t > 0 ? { at: hit, far: t * WAVE_SPEED } : null,
        drops: hit && !reduced ? flying(hit) : [],
      });
    },
    refresh() {
      stale = true;
    },
    drop(at) {
      hit ??= at;
    },
    dispose() {
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      water.dispose();
    },
  };
}

function landing(at: Point, { way, far }: (typeof THROWN)[number], k: number): Point {
  const out = 10 + far * k;
  return [at[0] + way[0] * out, at[1] + way[1] * out];
}

/** Puts the prompt under the water, in its own type, where the page has it. */
function lay(water: Water, label: HTMLElement, host: HTMLElement, width: number) {
  const [box, all] = [label.getBoundingClientRect(), host.getBoundingClientRect()];
  const scale = width / Math.max(1, all.width);
  const style = getComputedStyle(label);
  const picture = document.createElement("canvas");
  const pen = picture.getContext("2d");
  const ink = readColour(style.color);
  if (!pen || !ink || !box.width) return;
  // Whole pixels of the canvas, so the letters stay sharp.
  const left = Math.floor((box.left - all.left - 8) * scale);
  const low = Math.floor((all.bottom - box.bottom - 8) * scale);
  picture.width = Math.ceil((box.width + 16) * scale);
  picture.height = Math.ceil((box.height + 16) * scale);
  pen.font = `${style.fontWeight} ${Number.parseFloat(style.fontSize) * scale}px ${style.fontFamily}`;
  pen.letterSpacing = `${(Number.parseFloat(style.letterSpacing) || 0) * scale}px`;
  pen.textAlign = "center";
  pen.textBaseline = "middle";
  pen.fillText(label.textContent ?? "", picture.width / 2, picture.height / 2);
  water.setWords({
    picture,
    at: [left / scale, low / scale],
    size: [picture.width / scale, picture.height / scale],
    ink,
  });
  // The page keeps the words for a screen reader, and shows the water's.
  label.dataset.drawn = "";
}
