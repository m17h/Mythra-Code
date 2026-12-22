import { buildScene, type Look, type Scene } from "./scene.ts";
import { SETTLED_AT } from "./timeline.ts";

/** Plays the scene on a canvas: its clock, its sharpness, and what it does when it can't keep up. */
export interface Player {
  /** Straight to the settled frame, which goes on idling. */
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
  look: () => Look;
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
/** Settled, the drift is slow enough for about 30 frames a second, and the fan stays quiet. */
const IDLE_GAP_MS = 30;

/** Null when there's no WebGL2, or only a software one, which couldn't play it. */
export function play({ host, look, onSettled, onFail }: PlayerOptions): Player | null {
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

  let scene: Scene;
  let t = 0;
  let held: number | null = null;
  let level = 0;
  let frame = 0;
  let last = 0;
  let average = 0;
  let sum = 0;
  let count = 0;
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
  };
  const draw = (at: number) => scene.draw(at, canvas.width, canvas.height, look());

  const settle = () => {
    if (settled) return;
    settled = true;
    onSettled();
  };
  const finish = () => {
    if (settled) return;
    t = Math.max(t, SETTLED_AT);
    settle();
    // It comes up from the canvas on its last frame, so a skip isn't a jolt.
    canvas.animate({ opacity: [0, 1] }, { duration: 320, easing: "ease-out" });
  };

  /** Judged over a window of frames, so one hitch never costs the scene its sharpness. */
  const watch = (elapsed: number) => {
    average = average ? average * 0.9 + elapsed * 0.1 : elapsed;
    sum += Math.min(elapsed, 100);
    if (++count < WINDOW) return;
    const mean = sum / count;
    sum = count = 0;
    if (mean < LATE_MS) return;
    if (level < LEVELS.length - 1) {
      level = mean > HOPELESS_MS ? LEVELS.length - 1 : level + 1;
      fit();
    } else if (mean > HOPELESS_MS) finish();
  };

  const tick = (now: number) => {
    frame = 0;
    const elapsed = last ? now - last : 0;
    last = now;
    if (held === null) {
      // A long gap (another window, a stall) holds the scene where it was instead of jumping it on.
      t += Math.min(elapsed, 50) / 1000;
      if (!settled && elapsed > 0 && elapsed < 1000) watch(elapsed);
      if (t >= SETTLED_AT) settle();
    }
    if (!settled || held !== null || now - drawn >= IDLE_GAP_MS) {
      drawn = now;
      draw(held ?? t);
    }
    run();
  };
  const run = () => {
    const wanted = !ended && onScreen && document.visibilityState === "visible";
    if (wanted && !frame) frame = requestAnimationFrame(tick);
    if (wanted) return;
    cancelAnimationFrame(frame);
    frame = last = 0;
  };

  const resized = new ResizeObserver(() => {
    fit();
    // Resizing clears a canvas; drawing now keeps it from flashing.
    draw(held ?? t);
  });
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)?.isIntersecting ?? true;
    run();
  });
  const dispose = () => {
    if (ended) return;
    ended = true;
    run();
    resized.disconnect();
    seen.disconnect();
    document.removeEventListener("visibilitychange", run);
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
    // The first draw checks every program; a driver that refuses one is found here.
    draw(0);
  } catch (error) {
    console.error("The welcome scene couldn't start", error);
    dispose();
    return null;
  }
  resized.observe(host);
  seen.observe(host);
  document.addEventListener("visibilitychange", run);
  canvas.addEventListener("webglcontextlost", lost);
  run();

  return {
    finish,
    dispose,
    hold(at) {
      held = at;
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
