// @vitest-environment happy-dom
// Esc and a project's settings, wherever focus went. A layer hears its own keys only while focus is
// in it, and focus gets out: the first Esc in a field leaves the field, and a button that goes once
// it's pressed (Add, on a check found in the project) takes focus with it. Esc did nothing then.
import { connectToFake, FakeEngine } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { LayerShell } from "../project/LayerShell.tsx";
import { parseProjectSearch, useProjectLayerOpen, useProjectNav } from "../project/nav.ts";
import { useFrameKeys } from "./keys.ts";
import { FrameProvider, useFrame } from "./state.tsx";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Past the first-run setup, whose background would keep the keys to itself.
  localStorage.setItem("mythra.setup-seen.v1", "1");
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

function Page() {
  useFrameKeys();
  const nav = useProjectNav();
  const shell = { label: "Settings", title: "app", nav: null, contentKey: "checks" };
  return (
    <LayerShell {...shell} open={useProjectLayerOpen()} onClose={nav.close}>
      <input />
    </LayerShell>
  );
}

it("closes a project's settings on the second Esc, after the first one left a field", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const { client } = connectToFake(new FakeEngine());
  const router = createRouter({
    routeTree: createRootRoute({
      validateSearch: parseProjectSearch,
      component: () => (
        <FrameProvider>
          <Page />
        </FrameProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/?projectSettings=prj_1&section=checks"] }),
  });
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    ),
  );
  const open = () => "projectSettings" in router.state.location.search;
  const esc = () =>
    act(async () => {
      const at = document.activeElement ?? document.body;
      at.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });

  expect(document.activeElement?.tagName).toBe("INPUT");
  await esc();
  expect(document.activeElement).toBe(document.body);
  expect(open()).toBe(true);
  await esc();
  expect(open()).toBe(false);

  await act(async () => root.unmount());
  client.close();
  host.remove();
});

let sidebar = "";
function Narrow() {
  useFrameKeys();
  const { layout, closePeek } = useFrame();
  sidebar = layout.sidebar;
  // As Frame.tsx does when you go somewhere. It ran on every peek too, and shut it at once.
  useEffect(() => closePeek(), [closePeek]);
  return null;
}

it("keeps the peeked sidebar open, and does nothing under a dialog that must be answered", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const { client } = connectToFake(new FakeEngine());
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <FrameProvider>
          <Narrow />
        </FrameProvider>
      ),
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  // happy-dom lays nothing out, so the window has no width: as narrow as it gets.
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    ),
  );
  const press = (code: string, key = "") =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { code, key, ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
  expect(sidebar).toBe("closed");
  await press("KeyB");
  expect(sidebar).toBe("peek");

  const dialog = document.createElement("div");
  dialog.setAttribute("aria-modal", "true");
  document.body.append(dialog);
  await press("KeyB");
  await press("Digit1");
  expect(sidebar).toBe("peek");
  expect(router.state.location.pathname).toBe("/");
  dialog.remove();
  await press("KeyB");
  expect(sidebar).toBe("closed");
  // A key sent by a program, without its place on the keyboard (PLATFORM-075).
  await press("", "b");
  expect(sidebar).toBe("peek");

  await act(async () => root.unmount());
  client.close();
  host.remove();
});
