// @vitest-environment happy-dom
// Morgan opened the app and saw only the scene's last frame: it had played in a window that was behind
// another program, which WebView2 calls visible and focused (quirk: PLATFORM-048). And nothing may skip it.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { followWindow } from "../../frame/chrome.ts";
import { WelcomeScene } from "./index.ts";
import type { Player } from "./player.ts";
import { SETTLED_AT, STARTS_AT } from "./timeline.ts";

const shell = vi.hoisted(() => ({
  window: {
    shown: true,
    inFront: false,
    maximized: false,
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

it("waits for the user, and no click or key skips it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let now = 5000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let next: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => {
    next = f;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    next = null;
  });
  const play = (ms: number) => {
    for (const end = now + ms; now < end; ) {
      now += 16;
      const frame = next;
      next = null;
      frame?.(now);
    }
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    kind === "webgl2" ? { getExtension: () => null } : null) as never);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const front = (inFront: boolean) => shell.hear({ payload: { ...shell.window, inFront } });
  await followWindow();

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let settled = 0;
  let player: Player | undefined;
  await act(async () =>
    root.render(<WelcomeScene onSettled={() => settled++} onPlayer={(made) => (player = made)} />),
  );
  while (!player) await act(async () => void (await new Promise((done) => setTimeout(done))));
  const played = () => (player?.stats().t ?? 0) - STARTS_AT;
  const poke = () => {
    const canvas = host.querySelector("canvas");
    for (const type of ["pointerdown", "pointerup", "click"])
      canvas?.dispatchEvent(new Event(type, { bubbles: true }));
    for (const key of ["Enter", " ", "Escape"])
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  };

  play(60_000);
  expect(played()).toBe(0);

  front(true);
  play(3000);
  poke();
  play(16);
  expect(played()).toBeGreaterThan(2.9);
  expect(played()).toBeLessThan(3.1);

  front(false);
  play(60_000);
  expect(played()).toBeLessThan(3.1);

  // Someone who presses is there, even if the shell missed it.
  poke();
  play((SETTLED_AT - STARTS_AT - 4) * 1000);
  poke();
  expect(settled).toBe(0);
  play(1200);
  expect(settled).toBe(1);

  await act(async () => root.unmount());
  host.remove();
});
