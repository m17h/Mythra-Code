// @vitest-environment happy-dom
// Morgan opened the app and saw only the scene's last frame: it had played in a window that was behind
// another program, which WebView2 calls visible and focused (quirk: PLATFORM-048). It now waits for a click or
// Enter as well, with no sound before it, and once started nothing may skip it.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { followWindow } from "../../frame/chrome.ts";
import { until } from "../../testing/until.ts";
import { WelcomeScene } from "./index.ts";
import type { Player } from "./player.ts";
import { SETTLED_AT, STARTS_AT } from "./timeline.ts";
import type { Push } from "./water.ts";

const shell = vi.hoisted(() => ({
  window: {
    shown: true,
    inFront: false,
    maximized: false,
    fullscreen: false,
    maximizeHover: false,
    maximizePressed: false,
  },
  hear: (_: { payload: unknown }) => {},
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: async () => shell.window }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, hear: typeof shell.hear) => {
    shell.hear = hear;
  },
}));
vi.mock("./scene.ts", () => ({ buildScene: () => ({ draw() {}, setShadowSize() {} }) }));
// happy-dom has no graphics card: the water only notes what moves it.
const water = vi.hoisted(() => ({ pushes: [] as Push[], gone: 0 }));
vi.mock("./water.ts", () => ({
  LONGEST: 1 / 120,
  WAVE_SPEED: 280,
  buildWater: () => ({
    fit() {},
    still() {},
    takePaper() {},
    setWords() {},
    draw() {},
    step: (push: Push) => water.pushes.push(push),
    dispose: () => water.gone++,
  }),
}));
const splash = vi.fn();

const start = vi.fn();
const stop = vi.fn();
const close = vi.fn(async () => {});
const load = vi.fn(async () => new Response(new Uint8Array(1)));
let now = 5000;
let next: FrameRequestCallback | null = null;
let settled = 0;
let player: Player | undefined;
let host: HTMLElement;
let unmount: () => Promise<void>;

const play = (ms: number) =>
  act(async () => {
    for (const end = now + ms; now < end; ) {
      now += 16;
      const frame = next;
      next = null;
      frame?.(now);
    }
  });
const played = () => (player?.stats().t ?? 0) - STARTS_AT;
const front = (inFront: boolean) => shell.hear({ payload: { ...shell.window, inFront } });
const press = (key: string) =>
  act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
const mouse = (...types: string[]) =>
  act(async () => {
    const on = host.querySelector("button") ?? host.querySelector("canvas");
    const at = { bubbles: true, detail: 1, clientX: 40, pointerType: "mouse" };
    for (const type of types) on?.dispatchEvent(new PointerEvent(type, at));
  });
const click = () => mouse("pointerdown", "pointerup", "click");
const move = (clientX: number) =>
  act(async () => {
    window.dispatchEvent(new MouseEvent("pointermove", { clientX }));
  });
const stirred = () => water.pushes.some((push) => push.stick);
const splashed = () => water.pushes.some((push) => push.hits.length > 0);
async function mount() {
  host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(<WelcomeScene onSettled={() => settled++} onPlayer={(made) => (player = made)} />),
  );
  while (!player) await act(async () => void (await new Promise((done) => setTimeout(done))));
}
/** The rings run out: well over what they take. */
const RINGS_MS = 6000;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  [now, next, settled, player] = [5000, null, 0, undefined];
  [water.pushes, water.gone] = [[], 0];
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("fetch", load);
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      close = close;
      async suspend() {}
      async resume() {}
      get currentTime() {
        return now / 1000;
      }
      async decodeAudioData() {
        return { duration: 26 };
      }
      createBufferSource() {
        return {
          start: (...args: number[]) => (args.length ? start(...args) : splash()),
          stop,
          connect() {},
          disconnect() {},
        };
      }
    },
  );
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => {
    next = f;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    next = null;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    kind === "webgl2" ? { getExtension: () => null } : null) as never);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  await followWindow();
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
});

it("waits for a click in still water, then plays with its music, and nothing skips it", async () => {
  await mount();
  front(true);
  await play(60_000);
  await press("Escape");
  await press("x");
  await play(60_000);
  expect(played()).toBe(0);
  await until(() => load.mock.calls.length);
  expect(load).toHaveBeenCalledTimes(1);
  expect(splash).not.toHaveBeenCalled();
  // Nothing moves, so nothing is drawn, until the pointer does.
  expect(next).toBeNull();
  await move(10);
  await move(300);
  await play(1000);
  expect(stirred()).toBe(true);
  await play(10_000);
  expect(next).toBeNull();
  expect(played()).toBe(0);

  await mouse("pointerdown");
  // The press itself hits the water (Morgan: no waiting for a drop to fall).
  expect(splashed()).toBe(true);
  expect(splash).toHaveBeenCalledTimes(1);
  // The music gets ready behind the rings, and waits for them.
  expect(load).toHaveBeenCalledTimes(2);
  await mouse("pointerup", "click");
  await play(2000);
  expect(splash).toHaveBeenCalledTimes(1);
  expect(played()).toBe(0);
  expect(start).not.toHaveBeenCalled();
  while (water.gone === 0) await play(16);
  await play(3000);
  expect(played()).toBeCloseTo(3, 1);
  // From the bare sheet, together.
  expect(start).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[0]?.[1]).toBeLessThan(0.05);

  front(false);
  expect(stop).toHaveBeenCalledTimes(1);
  const left = played();
  await play(60_000);
  expect(played()).toBe(left);

  // Someone who presses is there, even if the shell missed it.
  await click();
  await play(16);
  expect(start).toHaveBeenLastCalledWith(0, played());
  await play((SETTLED_AT - STARTS_AT - 4) * 1000);
  await click();
  for (const key of ["Enter", " ", "Escape"]) await press(key);
  expect(settled).toBe(0);
  await play(1200);
  expect(settled).toBe(1);
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1); // the last piano note is still ringing
  await play(6000);
  expect(close).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(2);
});

// Behind another program until now, as far as the shell has said: the first press is also what brings it forward.
it.each([
  ["a click", click],
  ["Enter", () => press("Enter")],
  ["Space", () => press(" ")],
])("starts with %s, even one that also brings the window forward", async (_, begin) => {
  await mount();
  await begin();
  await play(RINGS_MS);
  expect(played()).toBeGreaterThan(0.5);
});

it("has no wake and no splash with reduced motion", async () => {
  document.documentElement.dataset.motion = "reduced";
  await mount();
  front(true);
  await move(10);
  await move(300);
  await click();
  await play(1500);
  expect(water.pushes).toEqual([]);
  expect(splash).not.toHaveBeenCalled();
  expect(played()).toBeGreaterThan(0.5);
});
