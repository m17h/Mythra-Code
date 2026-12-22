// @vitest-environment happy-dom
// Where the app opens. It opened on the last conversation, also when agents had finished meanwhile: the
// wrong page for "what happened while I was away" (acceptance demo, point 9). The other way round, it
// must not take a page away: not for what the user saw before closing it, nor from under a message
// that's being written.
import type { EntityOf, MythraClient } from "@mythra/client";
import { connectToFake, FakeEngine, makeDeskEntry, waitFor } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { rememberLocation } from "../routes/last.ts";
import { followWindow } from "./chrome.ts";
import { Opening, openingPlace, useStarting } from "./opening.ts";

type DeskEntry = EntityOf<"deskEntry">;

const shell = vi.hoisted(() => ({ say: (_state: object) => {} }));
const WINDOW = { shown: true, maximized: false, maximizeHover: false, maximizePressed: false };
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: async () => WINDOW }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, hear: (e: { payload: unknown }) => void) => {
    shell.say = (payload) => hear({ payload });
  },
}));

const THREAD = "/projects/prj_1/threads/thr_1";
const finished = (n: number, at: string) =>
  makeDeskEntry({
    id: `review:thr_${n}`,
    kind: "readyToReview",
    bucket: 3,
    threadId: `thr_${n}` as DeskEntry["threadId"],
    since: `2026-12-22T${at}:00.000Z` as DeskEntry["since"],
  });

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  engine = new FakeEngine();
  engine.put("deskEntry", finished(1, "08:00"));
});

afterEach(async () => {
  await close();
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function close() {
  await act(async () => root.unmount());
  client.close();
}

function Conversation() {
  return useStarting() ? null : <p>The conversation</p>;
}

/** A new window, as the app opens one. Resolves once it has heard from the engine. */
async function open() {
  root = createRoot(host);
  client = connectToFake(engine).client;
  const page = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Opening />
      </>
    ),
  });
  const at = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => page, path, component });
  const start = createRoute({
    getParentRoute: () => page,
    path: "/",
    beforeLoad: () => {
      throw redirect({ to: openingPlace(), replace: true });
    },
  });
  const router = createRouter({
    routeTree: page.addChildren([
      start,
      at("/inbox", () => null),
      at("/new", () => <textarea />),
      at("/projects/$p/threads/$t", Conversation),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    );
    await router.load();
  });
  await act(() => waitFor(client, (s) => s.topics.get("desk")?.phase === "live"));
  return router;
}
const show = (shown: boolean) => act(async () => shell.say({ ...WINDOW, shown }));

it("opens where it was, and on the Inbox when a thread finished meanwhile", async () => {
  rememberLocation(THREAD);
  // The first time, there's nothing to say what is new.
  let router = await open();
  expect(router.state.location.pathname).toBe(THREAD);
  expect(host.textContent).toBe("The conversation");
  // It finishes while the window is open: nothing jumps, and it isn't news the next time either.
  await act(async () => engine.put("deskEntry", finished(1, "09:00")));
  expect(router.state.location.pathname).toBe(THREAD);
  await close();
  router = await open();
  expect(router.state.location.pathname).toBe(THREAD);
  await close();

  engine.put("deskEntry", finished(1, "10:00"));
  router = await open();
  expect(router.state.location.pathname).toBe("/inbox");
  // Back goes to where it was.
  await act(async () => router.history.back());
  expect(router.state.location.pathname).toBe(THREAD);
  expect(host.textContent).toBe("The conversation");
});

it("does the same when the window comes back from the tray, but not from under what's being written", async () => {
  await followWindow();
  const router = await open();
  expect(router.state.location.pathname).toBe("/new");
  const field = host.querySelector("textarea") as HTMLTextAreaElement;

  await show(false);
  await show(true);
  expect(router.state.location.pathname).toBe("/new");

  field.value = "Round the shares";
  await show(false);
  await act(async () => engine.put("deskEntry", finished(2, "09:00")));
  await show(true);
  expect(router.state.location.pathname).toBe("/new");

  field.value = "";
  await show(false);
  await act(async () => engine.put("deskEntry", finished(3, "10:00")));
  expect(router.state.location.pathname).toBe("/new");
  await show(true);
  expect(router.state.location.pathname).toBe("/inbox");
});
