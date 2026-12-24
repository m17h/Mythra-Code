// @vitest-environment happy-dom
// The banner sat with the view, under Settings, a project's layers and the first-run setup. With one of
// those open and the engine away, controls went grey with no reason shown and Retry couldn't be clicked.
import { connectToFake, FakeEngine } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { openSetupAgain } from "../onboarding/progress.ts";
import { until } from "../testing/until.ts";
import { Frame } from "./Frame.tsx";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1366);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("says the engine is away, with a Retry that works, over Settings and the setup", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const engine = new FakeEngine();
  let away = true;
  const { client } = connectToFake(engine, {
    auth: () => ({ kind: "ticket", ticket: away ? "tkt_bogus" : engine.issueTicket() }),
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: Frame, notFoundComponent: () => null }),
    history: createMemoryHistory({ initialEntries: ["/?settings=general"] }),
  });
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    ),
  );
  const retry = () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry now");

  await until(retry);
  // Something is under a layer here, or this test says nothing.
  expect(host.querySelector('[role="dialog"][aria-label="Settings"]')).not.toBeNull();
  expect(host.querySelector("main")?.closest("[inert]")).not.toBeNull();
  expect(retry()?.closest("[inert]")).toBeNull();

  await act(async () => openSetupAgain());
  expect(host.querySelector('[aria-label="Settings"]')?.closest("[inert]")).not.toBeNull();
  expect(retry()?.closest("[inert]")).toBeNull();

  away = false;
  await act(async () => retry()?.click());
  await until(() => !retry());

  await act(async () => root.unmount());
  client.close();
  host.remove();
});
