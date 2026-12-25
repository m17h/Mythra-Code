// @vitest-environment happy-dom
// What a terminal tab can lose: the word that its shell ended (a dead panel looks like a broken one),
// a closed tab that comes back, and a key both the app and the shell act on.
import type { EntityOf, MythraClient } from "@mythra/client";
import { connectToFake, FakeEngine, makeThread, waitFor } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { FitAddon } from "@xterm/addon-fit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { FrameProvider } from "../frame/state.tsx";
import { until } from "../testing/until.ts";
import { DrawerContent } from "./DrawerContent.tsx";
import { disposeHost, hostFor } from "./terminals.ts";

const thread = makeThread({ id: "thr_A" });
const terminal = {
  ...{ id: "trm_1", threadId: thread.id, checkoutId: null, cwd: "C:\\app", shell: "cmd.exe" },
  ...{ cols: 80, rows: 24, status: "exited", exitCode: 4, outputId: "out_1" },
} as unknown as EntityOf<"terminal">;

let engine: FakeEngine;
let client: MythraClient;
/** Lets the client connect. */
let reach: () => void;
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(document, "fonts", { configurable: true, value: { check: () => true } });
  engine = new FakeEngine();
  engine.put("thread", thread);
  engine.put("terminal", terminal);
  const text = "C:\\app> exit 4\r\n";
  engine.world.outputs.set("out_1", {
    info: {
      ...{ id: "out_1", source: { kind: "terminal", id: terminal.id } },
      ...{ size: text.length, retainedFrom: 0, ended: true },
    },
    data: text,
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const auth = async () => {
    await reached;
    return { kind: "ticket" as const, ticket: engine.issueTicket() };
  };
  client = connectToFake(engine, { auth }).client;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  disposeHost(terminal.id);
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

it("says the shell ended also when its output is read after that, as after a reload", async () => {
  const t = hostFor(client, terminal);
  const written = () => new Promise<void>((done) => t.term.write("", done));
  t.exited(4);
  await written();
  reach();
  await waitFor(client, (s) => s.outputs.has("out_1"));
  await written();
  const lines = [0, 1, 2, 3].map((y) => t.term.buffer.active.getLine(y)?.translateToString(true));
  expect(lines).toContain("[The shell exited with code 4.]");
});

it("tells the engine when an ended terminal's tab is closed, or it comes back after a reload", async () => {
  engine.handle("terminal.close", () => ({}));
  reach();
  client.subscribe("thread", { threadId: thread.id });
  await waitFor(client, (s) => s.entities.terminal.has(terminal.id));
  const page = createRootRoute({
    component: () => (
      <FrameProvider>
        <DrawerContent threadId={thread.id} hide={null} />
      </FrameProvider>
    ),
  });
  const router = createRouter({ routeTree: page, history: createMemoryHistory() });
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    );
    await router.load();
  });
  const close = () => host.querySelector<HTMLElement>('[aria-label^="Close Terminal"]');
  await act(async () => close()?.click());
  await until(() => engine.requests.some((r) => r.method === "terminal.close"));
  expect(close()).toBeNull();
});

it("leaves a key the app has taken to the app", () => {
  const { term } = hostFor(client, terminal);
  term.open(host);
  const typed: string[] = [];
  term.onData((d) => typed.push(d));
  const press = (taken: boolean) => {
    const at = { key: " ", code: "Space", keyCode: 32, ctrlKey: true };
    const e = new KeyboardEvent("keydown", { ...at, bubbles: true, cancelable: true });
    if (taken) e.preventDefault();
    term.textarea?.dispatchEvent(e);
  };
  press(true);
  expect(typed).toEqual([]);
  press(false);
  expect(typed).toEqual(["\0"]);
});

// quirk: PLATFORM-111
it("is fitted only once it's on screen", () => {
  let seen = (_: boolean) => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
        // The last one made is the host's, after xterm's own.
        seen = (isIntersecting) => tell([{ isIntersecting }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  const fit = vi.spyOn(FitAddon.prototype, "fit").mockImplementation(() => {});
  const t = hostFor(client, terminal);
  t.attach(host);
  const onScreen = seen;
  t.fit();
  expect(fit).not.toHaveBeenCalled();
  onScreen(true);
  expect(fit).toHaveBeenCalledTimes(1);
  // Another tab, and back: the panel is there before xterm knows.
  onScreen(false);
  t.attach(document.body.appendChild(document.createElement("div")));
  expect(fit).toHaveBeenCalledTimes(1);
  onScreen(true);
  expect(fit).toHaveBeenCalledTimes(2);
});
