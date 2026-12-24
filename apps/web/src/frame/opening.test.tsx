// @vitest-environment happy-dom
// Where the app opens. It opened on the last conversation, also when agents had finished meanwhile: the
// wrong page for "what happened while I was away" (acceptance demo, point 9). The other way round, it
// must not take a page away: not for what the user saw before closing it, nor from under a message
// that's being written. A click on a notification only brought the window forward, and the shell never
// heard which thread was on screen, so it notified about that one too.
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
  useParams,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { rememberLocation } from "../routes/last.ts";
import { followWindow } from "./chrome.ts";
import { followClicks, OnScreen } from "./notifications.ts";
import { Opening, openingPlace } from "./opening.ts";
import { useStarting } from "./settling.ts";

type DeskEntry = EntityOf<"deskEntry">;

/** The desktop shell: what it says, the click it keeps until it's asked, and what it was told. */
const shell = vi.hoisted(() => ({
  hear: {} as Record<string, (e: { payload: unknown }) => void>,
  clicked: null as object | null,
  onScreen: null as unknown,
}));
const WINDOW = {
  shown: true,
  inFront: true,
  maximized: false,
  fullscreen: false,
  maximizeHover: false,
  maximizePressed: false,
};
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: unknown) => {
    if (command === "shell_window_state") return WINDOW;
    if (command === "shell_set_active_thread") shell.onScreen = args;
    if (command !== "shell_take_navigation") return null;
    const { clicked } = shell;
    shell.clicked = null;
    return clicked;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, hear: (e: { payload: unknown }) => void) => {
    shell.hear[name] = hear;
  },
}));

const THREAD = "/projects/prj_1/threads/thr_1";
const finished = (n: number, at: string) =>
  makeDeskEntry({
    id: `finished:trn_${n}_${at}`,
    kind: "finished",
    outcome: "completed",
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

/** The threads whose conversation was on screen, even for a moment. */
let drawn: string[] = [];
function Conversation() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  if (useStarting()) return null;
  drawn.push(threadId);
  return <p>The conversation</p>;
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
        <OnScreen />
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
      at("/projects/$projectId/threads/$threadId", Conversation),
      at("/projects/$projectId/threads/$threadId/agents/$agentId", Conversation),
      at("/projects/$projectId/threads/$threadId/receipt", () => null),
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
const say = (event: string, payload: object | null) => shell.hear[event]?.({ payload });
const show = (shown: boolean) => act(async () => say("mythra:window", { ...WINDOW, shown }));

const news = (threadId: string, receiptId?: string) => ({
  projectId: "prj_1",
  threadId,
  reason: receiptId ? "finished" : "needsYou",
  deskEntryId: "trn_1",
  receiptId,
});
/** The user clicks a notification. The shell says so and opens the window, and waits for nothing. */
const click = (target: object) =>
  act(async () => {
    shell.clicked = target;
    say("mythra:navigate", null);
    say("mythra:window", WINDOW);
  });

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
  drawn = [];
  router = await open();
  expect(router.state.location.pathname).toBe("/inbox");
  expect(drawn).toEqual([]);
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

it("goes to what a clicked notification is about, wherever the window was", async () => {
  await followWindow();
  await followClicks();
  const router = await open();
  const at = () => router.state.location.pathname;
  // Behind another window, or minimized.
  await click(news("thr_2"));
  expect(at()).toBe("/projects/prj_1/threads/thr_2");
  // In the tray. What's new since doesn't take it to the Inbox, not even from where it was already.
  for (const n of [3, 4]) {
    await show(false);
    await act(async () => engine.put("deskEntry", finished(n, "09:00")));
    await click(news("thr_3", "rcp_3"));
    expect(at()).toBe("/projects/prj_1/threads/thr_3/receipt");
  }
  // Only the click did that.
  await show(false);
  await act(async () => engine.put("deskEntry", finished(5, "09:00")));
  await show(true);
  expect(at()).toBe("/inbox");
});

it("opens a new window on what was clicked before there was one", async () => {
  rememberLocation(THREAD);
  await open();
  await close();
  engine.put("deskEntry", finished(2, "09:00"));
  drawn = [];
  shell.clicked = news("thr_2");
  // As main.tsx does, before anything is drawn.
  void followClicks();
  const router = await open();
  expect(router.state.location.pathname).toBe("/projects/prj_1/threads/thr_2");
  expect(new Set(drawn)).toEqual(new Set(["thr_2"]));
});

// Morgan (I5): once the user saw a thread that finished, wherever, it leaves the Inbox. Not when the
// window only had it on screen behind another one, or was on its way to the Inbox to show it.
it("tells the engine a finished thread was seen once it's in front of the user", async () => {
  engine.handle("thread.seen", ({ threadId }) => {
    for (const e of engine.world.list("deskEntry")) {
      if (e.threadId === threadId) engine.remove("deskEntry", String(e.id));
    }
    return {};
  });
  const seen = () =>
    engine.requests
      .filter((r) => r.method === "thread.seen")
      .map((r) => (r.params as { args: { threadId: string } }).args.threadId);
  await followWindow();
  rememberLocation(THREAD);
  const router = await open();
  await act(() => waitFor(client, (s) => s.entities.deskEntry.size === 0));
  expect(seen()).toEqual(["thr_1"]);

  // In the tray, then back: the window goes to the Inbox, where it still is.
  await show(false);
  await act(async () => engine.put("deskEntry", finished(1, "09:00")));
  await show(true);
  expect(router.state.location.pathname).toBe("/inbox");
  expect(seen()).toHaveLength(1);

  // Behind another window, until that one goes away.
  await act(async () => say("mythra:window", { ...WINDOW, inFront: false }));
  await act(async () => router.history.push(THREAD));
  expect(seen()).toHaveLength(1);
  await act(async () => say("mythra:window", WINDOW));
  await act(() => waitFor(client, (s) => s.entities.deskEntry.size === 0));
  expect(seen()).toEqual(["thr_1", "thr_1"]);
});

it("tells the shell which thread is on screen", async () => {
  const router = await open();
  const told = async (href: string) => {
    await act(async () => router.history.push(href));
    return shell.onScreen;
  };
  expect(await told(THREAD)).toEqual({ threadId: "thr_1", receipt: false });
  expect(await told(`${THREAD}/agents/thr_9`)).toEqual({ threadId: "thr_9", receipt: false });
  expect(await told(`${THREAD}/receipt`)).toEqual({ threadId: "thr_1", receipt: true });
  // Under a layer it isn't.
  expect(await told(`${THREAD}?settings=general`)).toMatchObject({ threadId: null });
  expect(await told(THREAD)).toMatchObject({ threadId: "thr_1" });
  expect(await told(`${THREAD}?projectSettings=prj_1`)).toMatchObject({ threadId: null });
  expect(await told("/inbox")).toMatchObject({ threadId: null });
});
