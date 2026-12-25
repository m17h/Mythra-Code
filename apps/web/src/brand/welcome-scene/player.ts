import { buildPond, type Pond } from "./pond.ts";
import { buildScene, type Look, type Scene } from "./scene.ts";
import { Soundtrack } from "./soundtrack.ts";
import { SETTLED_AT, STARTS_AT } from "./timeline.ts";
import type { Point } from "./water.ts";

/** Plays the scene on a canvas, once the user has started it: its clock, its sharpness, and what it does when it can't keep up. */
export interface Player {
  /** The user came to the window, or left it (`watched`): the clock runs only while they're there. */
  sync(): void;
  /** Hits the water there, at once (CSS pixels from the canvas's bottom left; its middle without a
   *  place). The scene plays once the rings are gone. */
  start(at?: Point): void;
  /** The app's colours or fonts changed: what stands still is drawn again. */
  repaint(): void;
  /** Straight to the settled frame, which goes on idling: for someone who has seen it, and a computer
   *  that can't keep up. */
  finish(): void;
  /** Development: hold the clock at a moment, or let it run again with `null`. */
  hold(t: number | null): void;
  /** Development: draws a moment, waits for the graphics card, and returns the milliseconds it took. */
  measure(t: number): number;
  /** Development: `frame` is the recent milliseconds between frames; `level` is what was given up. */
  stats(): { t: number; frame: number; level: number; width: number; height: number };
  dispose(): void;
}

export interface PlayerOptions {
  host: HTMLElement;
  /** The prompt, which waits with the water until `start`. */
  label: HTMLElement;
  look: () => Look;
  /** The user has the window in front of them. */
  watched: () => boolean;
  /** Reduced motion: still water, and no splash. */
  reduced: boolean;
  /** It no longer waits for the user. */
  onStart: () => void;
  onSettled: () => void;
  /** The scene can't be shown on this computer any more: show something still instead. */
  onFail: () => void;
}

/** What it gives up, in order, when frames are late: sharpness and finer shadows. */
const LEVELS = [
  { ratio: 2, pixels: 3_400_000, shadow: 2048 },
  { ratio: 1.5, pixels: 2_100_000, shadow: 2048 },
  { ratio: 1, pixels: 1_300_000, shadow: 1024 },
  { ratio: 0.75, pixels: 700_000, shadow: 1024 },
] as const;
const WINDOW = 24;
const LATE_MS = 21;
const HOPELESS_MS = 55;
/** How many windows in a row have to be hopeless, with everything given up, before it goes to the end:
 *  over 6 s of them. An app that is still starting is slow for a moment, and mustn't cost the scene. */
const HOPELESS_WINDOWS = 5;
/** Settled, the drift is slow enough for about 30 frames a second, and the fan stays quiet. */
const IDLE_GAP_MS = 30;

/** Null when there's no WebGL2, or only a software one, which couldn't play it. */
export function play(options: PlayerOptions): Player | null {
  const { host, label, look, watched, reduced, onStart, onSettled, onFail } = options;
  const canvas = document.createElement("canvas");
  canvas.role = "img";
  canvas.ariaLabel = "Mythra Code";
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: true,
    failIfMajorPerformanceCaveat: true,
    powerPreference: "high-performance",
  });
  if (!gl) return null;

  const music = new Soundtrack();
  let scene: Scene;
  let pond: Pond | null = null;
  let started = false;
  let t = STARTS_AT;
  let held: number | null = null;
  let level = 0;
  let frame = 0;
  let last = 0;
  let average = 0;
  let sum = 0;
  let count = 0;
  let hopeless = 0;
  let settled = false;
  let onScreen = true;
  let ended = false;
  let drawn = 0;

  const fit = () => {
    const { ratio, pixels, shadow } = LEVELS[level] as (typeof LEVELS)[number];
    const [w, h] = [host.clientWidth, host.clientHeight];
    const scale = Math.min(window.devicePixelRatio, ratio, Math.sqrt(pixels / Math.max(1, w * h)));
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    scene.setShadowSize(shadow);
    pond?.refresh();
  };
  const draw = (at: number) => scene.draw(at, canvas.width, canvas.height, look());

  /** What there is to see now: the water while it's there, else the scene. */
  const paint = () => {
    if (pond && held === null) pond.draw(canvas.width, canvas.height, look());
    else draw(held ?? t);
  };
  const drain = () => {
    pond?.dispose();
    pond = null;
  };
  const begin = () => {
    if (started) return;
    started = true;
    onStart();
  };

  const settle = () => {
    if (settled) return;
    settled = true;
    onSettled();
  };
  const finish = () => {
    if (settled) return;
    begin();
    drain();
    music.dispose();
    t = Math.max(t, SETTLED_AT);
    settle();
    if (!frame) paint();
    // It comes up from the canvas on its last frame, so it isn't a jolt.
    canvas.animate({ opacity: [0, 1] }, { duration: 320, easing: "ease-out" });
  };

  /** Judged over a window of frames, so one hitch never costs the scene its sharpness. */
  const watch = (elapsed: number) => {
    average = average ? average * 0.9 + elapsed * 0.1 : elapsed;
    sum += Math.min(elapsed, 100);
    if (++count < WINDOW) return;
    const mean = sum / count;
    sum = count = 0;
    if (mean <= HOPELESS_MS) hopeless = 0;
    if (mean < LATE_MS) return;
    if (level < LEVELS.length - 1) {
      level = mean > HOPELESS_MS ? LEVELS.length - 1 : level + 1;
      fit();
    } else if (!pond && mean > HOPELESS_MS && ++hopeless >= HOPELESS_WINDOWS) finish();
  };

  const tick = (now: number) => {
    frame = 0;
    const elapsed = last ? now - last : 0;
    last = now;
    if (pond && held === null) {
      pond.step(elapsed);
      if (elapsed > 0 && elapsed < 1000) watch(elapsed);
      // The bare sheet is where the scene's clock starts.
      if (pond.over()) drain();
    } else if (held === null) {
      // A long gap (another window, a stall) holds the scene where it was instead of jumping it on.
      t += Math.min(elapsed, 50) / 1000;
      if (!settled && elapsed > 0 && elapsed < 1000) watch(elapsed);
      if (t >= SETTLED_AT) settle();
      // The last piano note rings out under the words after the picture settles.
      music.follow(t - STARTS_AT);
    }
    if (!settled || held !== null || now - drawn >= IDLE_GAP_MS) {
      drawn = now;
      paint();
    }
    run();
  };
  const run = () => {
    const moving = started || (!!pond && !pond.still());
    const wanted = !ended && onScreen && watched() && moving;
    if (wanted && !frame) frame = requestAnimationFrame(tick);
    if (wanted) return;
    music.pause();
    cancelAnimationFrame(frame);
    // What was slow before the user left says nothing about when they're back.
    frame = last = sum = count = hopeless = 0;
  };

  const resized = new ResizeObserver(() => {
    fit();
    // The words have moved, even if the canvas is no bigger.
    pond?.refresh();
    // Resizing clears a canvas; drawing now keeps it from flashing.
    paint();
  });
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)?.isIntersecting ?? true;
    run();
  });
  const dispose = () => {
    if (ended) return;
    ended = true;
    music.dispose();
    drain();
    run();
    resized.disconnect();
    seen.disconnect();
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.remove();
    // Frees every buffer, texture and program at once, without waiting for garbage collection.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  const lost = () => {
    dispose();
    onFail();
  };

  try {
    scene = buildScene(gl);
    host.append(canvas);
    fit();
    // A program is checked the first time it's used: a driver that refuses one is found here, and the
    // bunch's are ready before the drawing needs them.
    draw(0);
    pond = buildPond({
      gl,
      host,
      label,
      reduced,
      drawPaper: () => draw(STARTS_AT),
      onStir: () => run(),
    });
    paint();
  } catch (error) {
    console.error("The welcome scene couldn't start", error);
    dispose();
    return null;
  }
  resized.observe(host);
  seen.observe(host);
  canvas.addEventListener("webglcontextlost", lost);
  run();
  // After whoever has seen the scene went to its end, which needs no sound.
  setTimeout(() => music.prepare(!reduced));

  return {
    sync: run,
    start(at = [host.clientWidth / 2, host.clientHeight / 2]) {
      if (started || ended) return;
      begin();
      // In the press itself, which is what a browser lets sound start on.
      music.open();
      if (pond && !reduced) music.splash();
      pond?.strike(at);
      run();
    },
    repaint() {
      pond?.refresh();
      if (!frame) paint();
    },
    finish,
    dispose,
    hold(at) {
      held = at;
      if (at !== null) music.pause();
      if (!frame) paint();
      run();
    },
    measure(at) {
      const start = performance.now();
      draw(at);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      return performance.now() - start;
    },
    stats: () => ({ t, frame: average, level, width: canvas.width, height: canvas.height }),
  };
}
