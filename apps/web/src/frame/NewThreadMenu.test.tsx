// @vitest-environment happy-dom
// New thread is the only place to choose between a chat and a project (decisions/0017): the new-thread
// screen has no switch to put a wrong choice right. So each row must open its own kind, and Ctrl+N
// (plain /new) the last one chosen, not whatever the switch once remembered.
import type { EntityOf } from "@mythra/client";
import { connectToFake, FAKE_CAPABILITIES, FakeEngine } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { NewThreadPage } from "../routes/NewThreadPage.tsx";
import { NewThreadMenu } from "./NewThreadMenu.tsx";

beforeEach(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("opens a chat or the project picked, and Ctrl+N the last one", async () => {
  const engine = new FakeEngine({ capabilities: [...FAKE_CAPABILITIES, "chats"] });
  const resolved = { effective: { roles: { main: {} } }, origins: {} };
  engine.handle("projectConfig.get", () => ({ resolved }));
  for (const [id, name] of [
    ["prj_1", "acme"],
    ["prj_2", "billing"],
  ])
    engine.put("project", {
      id,
      rev: 1,
      name,
      path: `C:/${name}`,
      hostId: engine.world.hostId,
      kind: "git",
      state: "ready",
      trusted: true,
      worktreeSetupCommand: null,
      createdAt: "2026-12-22T08:00:00.000Z",
    } as EntityOf<"project">);
  const { client } = connectToFake(engine);
  const page = createRootRoute({
    component: () => (
      <>
        <NewThreadMenu
          trigger={(p) => (
            <button type="button" {...p}>
              New thread
            </button>
          )}
        />
        <Outlet />
      </>
    ),
  });
  const at = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => page, path, component });
  const router = createRouter({
    routeTree: page.addChildren([at("/inbox", () => null), at("/new", NewThreadPage)]),
    history: createMemoryHistory({ initialEntries: ["/inbox"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    ),
  );
  const go = (to: string) => act(() => router.navigate({ to }));
  const choose = async (name: string) => {
    await go("/inbox");
    await act(async () => host.querySelector("button")?.click());
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    await act(async () => rows.find((r) => r.textContent?.includes(name))?.click());
  };
  const heading = () => host.querySelector("h1")?.textContent;
  const chip = () => host.querySelector('[aria-label^="Project: "]')?.getAttribute("aria-label");

  await choose("Chat");
  expect(heading()).toBe("What should we talk about?");
  expect(chip()).toBeUndefined();
  await choose("billing");
  expect(heading()).toBe("What should we build?");
  expect(chip()).toBe("Project: billing");
  await go("/inbox");
  await go("/new");
  expect(chip()).toBe("Project: billing");
  await choose("Chat");
  await go("/inbox");
  await go("/new");
  expect(heading()).toBe("What should we talk about?");

  await act(async () => root.unmount());
  client.close();
  host.remove();
});
