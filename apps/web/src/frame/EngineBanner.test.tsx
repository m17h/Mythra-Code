// @vitest-environment happy-dom
// The banner sat with the view, under Settings, a project's layers and the first-run setup. With one of
// those open and the engine away, controls went grey with no reason shown and Retry couldn't be clicked.
import { connect } from "@mythra/client";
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
import { EngineBanner } from "./EngineBanner.tsx";
import { followEngineWait } from "./engineWait.ts";
import { Frame } from "./Frame.tsx";

const shell = vi.hoisted(() => ({ hears: (_: { payload: unknown }) => {}, wait: null as unknown }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: async () => shell.wait }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, hears: typeof shell.hears) => {
    shell.hears = hears;
    return () => {};
  },
}));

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

// Opened again after Quit › Wait, the app showed nothing for a minute, and then "Lost the engine".
it("says from the start that the last session's work is still going, until the shell says it isn't", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  // The shell answers once there's an engine: the client only waits, and no attempt has failed.
  const client = connect({
    endpoint: () => new Promise<never>(() => {}),
    client: { kind: "desktop", version: "9.9.9-test" },
  });
  shell.wait = { state: "finishing", activeWork: 2 };
  await followEngineWait();
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <EngineBanner />
      </EngineContext>,
    ),
  );
  expect(host.textContent).toContain("2 agents or commands are still going");
  expect(host.querySelector("button")).toBeNull();

  await act(async () => shell.hears({ payload: { state: "notAnswering" } }));
  expect(host.textContent).toContain("restart the computer");
  expect(host.querySelector("button")?.textContent).toBe("Retry now");

  await act(async () => shell.hears({ payload: null }));
  expect(host.textContent).toBe("");

  await act(async () => root.unmount());
  client.close();
});
