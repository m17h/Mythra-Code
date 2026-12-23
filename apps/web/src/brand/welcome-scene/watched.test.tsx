// @vitest-environment happy-dom
// Morgan opened the app and saw only the scene's last frame: the 12 seconds had played in a window that was
// behind another program, which WebView2 calls visible and focused (quirk: PLATFORM-048).
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { followWindow } from "../../frame/chrome.ts";
import { WelcomeScene } from "./index.ts";
import type { Player } from "./player.ts";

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

it("waits for the user, and the click that brings them there doesn't skip it", async () => {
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
  const t = () => player?.stats().t ?? -1;
  const click = () => {
    for (const type of ["pointerdown", "click"]) {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, "timeStamp", { value: now });
      host.querySelector("canvas")?.dispatchEvent(event);
    }
  };

  play(60_000);
  expect(t()).toBe(0);

  front(true);
  click();
  play(3000);
  expect(t()).toBeGreaterThan(2.9);
  expect(t()).toBeLessThan(3.1);

  front(false);
  play(60_000);
  expect(t()).toBeLessThan(3.1);
  expect(settled).toBe(0);

  front(true);
  play(1000);
  click();
  expect(settled).toBe(1);

  await act(async () => root.unmount());
  host.remove();
});
