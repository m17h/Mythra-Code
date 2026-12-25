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

const shell = vi.hoisted(() => ({
  hears: (_: { payload: unknown }) => {},
  wait: null as unknown,
  /** What Stop them asked of the shell, and whether that engine can be reached. */
  stops: 0,
  reachable: true,
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: async (command: string) => {
    if (command !== "shell_stop_last_engine") return shell.wait;
    shell.stops++;
    if (!shell.reachable) throw "drain: timeout";
    return null;
  },
}));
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

const finishing = { state: "finishing", activeWork: 2, openRequests: 0, stopping: false };

/** The banner while the shell waits: it answers once there's an engine, and no attempt has failed. */
async function waiting(wait: unknown) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = connect({
    endpoint: () => new Promise<never>(() => {}),
    client: { kind: "desktop", version: "9.9.9-test" },
  });
  shell.wait = wait;
  await followEngineWait();
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <EngineBanner />
      </EngineContext>,
    ),
  );
  return {
    host,
    says: (payload: unknown) => act(async () => shell.hears({ payload })),
    end: async () => {
      await act(async () => root.unmount());
      client.close();
      host.remove();
    },
  };
}

// Opened again after Quit › Wait, the app showed nothing for a minute, and then "Lost the engine".
it("says from the start that the last session's work is still going, until the shell says it isn't", async () => {
  const { host, says, end } = await waiting(finishing);
  expect(host.textContent).toContain("2 agents or commands are still going");
  expect(host.querySelector("button")?.textContent).toBe("Stop them");

  await says({ state: "notAnswering" });
  expect(host.textContent).toContain("restart the computer");
  expect(host.querySelector("button")?.textContent).toBe("Retry now");

  await says(null);
  expect(host.textContent).toBe("");
  await end();
});

// An agent that asked something after Quit › Wait could get no answer, and held the app up for an hour.
it("stops the last session's work once the user confirms, and says so until the app goes on", async () => {
  const { host, says, end } = await waiting({ ...finishing, openRequests: 1 });
  const dialog = () => document.querySelector('[data-state="open"] > [role="alertdialog"]');
  const press = (label: string, inside: Element | null) =>
    act(async () =>
      [...(inside?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label)?.click(),
    );
  expect(host.textContent).toContain("1 question or approval");

  await press("Stop them", host);
  expect(dialog()?.textContent).toContain("2 agents or commands are still going");
  expect(document.activeElement?.textContent).toBe("Keep waiting");
  await press("Keep waiting", dialog());
  expect(dialog()).toBeNull();
  expect(shell.stops).toBe(0);

  shell.reachable = false;
  await press("Stop them", host);
  await press("Stop them", dialog());
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("nothing was stopped");
  shell.reachable = true;
  await press("Stop them", dialog());
  expect(shell.stops).toBe(2);

  await says({ ...finishing, stopping: true });
  expect(dialog()).toBeNull();
  expect(host.textContent).toContain("Stopping the last session's work");
  expect(host.querySelector("button")).toBeNull();
  await says(null);
  expect(host.textContent).toBe("");
  await end();
});

it("asks nothing any more when that work ends by itself", async () => {
  const { host, says, end } = await waiting(finishing);
  await act(async () => host.querySelector("button")?.click());
  expect(document.querySelector('[data-state="open"] > [role="alertdialog"]')).not.toBeNull();
  await says(null);
  expect(document.querySelector('[data-state="open"] > [role="alertdialog"]')).toBeNull();
  // A later wait is a new question.
  await says(finishing);
  expect(document.querySelector('[data-state="open"] > [role="alertdialog"]')).toBeNull();
  await end();
});
