// @vitest-environment happy-dom
// Nothing in the app led to the user guide. It has to be where someone looks for help, Ctrl+K and
// Settings, and open while the engine is away: that's when it's needed most.
import type { MythraClient } from "@mythra/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { Palette } from "../palette/Palette.tsx";
import { closePalette, openPalette } from "../palette/store.ts";
import { General } from "../settings/General.tsx";
import { FrameProvider } from "./state.tsx";

const shell = vi.hoisted(() => ({ asked: [] as unknown[][] }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (...args: unknown[]) => {
    shell.asked.push(args);
    return null;
  },
}));

const OPENED = [
  "shell_open_url",
  { url: "https://github.com/m17h/Mythra-Code/blob/main/docs/guide/README.md" },
];

let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // The engine never answers.
  client = connectWeb(() => new Promise(() => {}), { logger: { warn: () => {} } });
});

afterEach(async () => {
  await act(async () => {
    closePalette();
    root.unmount();
  });
  client.close();
  host.remove();
  shell.asked.length = 0;
  vi.unstubAllGlobals();
});

async function mount(page: ReactNode) {
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const routeTree = createRootRoute({ component: () => <FrameProvider>{page}</FrameProvider> });
  const router = createRouter({ routeTree, history });
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router} />
      </EngineContext>,
    );
    await router.load();
  });
}

it("opens from Ctrl+K, found by typing help", async () => {
  await mount(<Palette />);
  await act(async () => openPalette());
  const field = document.querySelector<HTMLInputElement>('[role="combobox"]');
  if (!field) throw new Error("no palette");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "help");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const active = document.getElementById(field.getAttribute("aria-activedescendant") ?? "");
  expect(active?.textContent ?? "").toContain("User guide");
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(shell.asked).toEqual([OPENED]);
});

it("opens from Settings › General", async () => {
  await mount(<General />);
  shell.asked.length = 0;
  const button = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Open user guide",
  );
  await act(async () => button?.click());
  expect(shell.asked).toEqual([OPENED]);
});
