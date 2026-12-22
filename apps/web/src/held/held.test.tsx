// @vitest-environment happy-dom
// A message a restart caught, or whose delivery was never confirmed, held its thread for good: no
// button anywhere answered the hold, so nothing could be sent, stopped, archived, kept or landed.
// Each choice has to reach the engine as its own command, once, at the revision on screen. And
// nothing goes out before a press: sending a message that did arrive repeats the agent's work.
import type { MythraClient } from "@mythra/client";
import {
  FakeEngine,
  makeDeskEntry,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { InboxPage } from "../inbox/InboxPage.tsx";
import { Thread } from "../Thread.tsx";

const threadId = "thr_A";
const turnId = "trn_T1";
const since = TEST_TIME;
const idle = makeThread({ id: threadId, rev: 6, title: "Add the retry queue" });
const message = {
  ...{ id: turnId, rev: 1, threadId, seq: 1, origin: "user", stopRequested: false },
  ...{ input: { text: "Retry each upload three times" }, binding: idle.binding },
  ...{ status: "queued", delivery: "notSent", runtime: { generation: 1 }, createdAt: TEST_TIME },
};
/** Caught by the restart before it was sent. */
const waiting = {
  hold: { reason: "engineRestart", since, turnId },
  thread: { ...idle, activeTurnId: turnId, activity: "held" },
  turn: message,
};
/** On its way when the engine stopped. */
const unconfirmed = {
  hold: { reason: "deliveryUnknown", since, turnId },
  thread: { ...idle, activeTurnId: turnId, activity: "unresolved" },
  turn: { ...message, status: "unresolved", delivery: "unknown" },
};
/** What dropping the message left behind, before that lifted the hold too. */
const leftOver = {
  hold: { reason: "engineRestart", since },
  thread: { ...idle, activity: "held" },
  turn: { ...message, status: "cancelled", endReason: "stoppedByUser", endedAt: TEST_TIME },
};

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let history: ReturnType<typeof createMemoryHistory>;
let now: number;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  for (const method of ["thread.releaseHold", "turn.resolve"]) engine.handle(method, () => ({}));
  engine.handle("turn.stop", () => ({ latched: true }));
  engine.handle("providers.models", () => ({ models: [] }));
  engine.handle("threads.list", () => ({ threads: [...engine.world.list("thread")] }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function put({ thread, turn, hold }: typeof waiting | typeof unconfirmed | typeof leftOver) {
  engine.put("thread", { ...thread, hold });
  engine.put("turn", turn);
}

async function mount(page: ReactNode) {
  client = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  history = createMemoryHistory({ initialEntries: ["/inbox"] });
  const router = createRouter({ routeTree: createRootRoute(), history });
  await act(async () => {
    root.render(
      <RouterContextProvider router={router}>
        <EngineContext value={client}>{page}</EngineContext>
      </RouterContextProvider>,
    );
  });
  await act(() => waitFor(client, (s) => s.topics.get(`thread:${threadId}`)?.phase === "live"));
}

/** Every command that reached the engine, in order. */
const sent = () =>
  engine.requests.flatMap(({ method, params }) => {
    const { cmd, args } = params as { cmd?: { expectRev?: number }; args?: unknown };
    return cmd ? [{ method, args, rev: cmd.expectRev }] : [];
  });

function button(label: string) {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label));
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

const release = { method: "thread.releaseHold", args: { threadId }, rev: 6 };
const stop = { method: "turn.stop", args: { threadId, turnId }, rev: undefined };
const resolve = (decision: string) => ({
  ...{ method: "turn.resolve", args: { turnId, decision }, rev: 6 },
});

it.each([
  ["a waiting message: sent", waiting, "Send it now", release],
  ["a waiting message: dropped", waiting, "Don't send", stop],
  ["an unconfirmed one: sent again", unconfirmed, "Send it again", resolve("retry")],
  ["an unconfirmed one: it arrived", unconfirmed, "It arrived", resolve("markDelivered")],
  ["an unconfirmed one: dropped", unconfirmed, "Don't send", resolve("discard")],
  ["a hold with no message: lifted", leftOver, "Carry on", release],
])("in the thread, %s", async (_, state, label, command) => {
  put(state);
  await mount(<Thread threadId={idle.id} projectId={idle.projectId} />);
  expect(sent()).toEqual([]);
  await act(async () => {
    button(label).click();
    button(label).click();
  });
  expect(sent()).toEqual([command]);
});

const ctrl = (key: string) =>
  act(async () => {
    const init = { key, ctrlKey: true, bubbles: true, cancelable: true };
    document.body.dispatchEvent(new KeyboardEvent("keydown", init));
  });
const selected = () => host.querySelector("[aria-selected=true]")?.textContent;

it("in the Inbox, a waiting message opens in place and Ctrl+Enter sends it", async () => {
  put(waiting);
  const entry = { id: `held:${threadId}`, kind: "queueHeld", threadId, refs: { turnId } };
  engine.put("deskEntry", makeDeskEntry(entry));
  await mount(<InboxPage />);
  expect(selected()).toContain(message.input.text);
  // A press that was on its way before the row was there isn't for it.
  await ctrl("Enter");
  expect(sent()).toEqual([]);
  now += 1_000;
  await ctrl("Enter");
  await ctrl("Enter");
  expect(sent()).toEqual([release]);
});

it("in the Inbox, no key answers for a message that may have arrived", async () => {
  put(unconfirmed);
  const entry = { id: `deliveryUnknown:${threadId}`, kind: "deliveryUnknown", threadId };
  engine.put("deskEntry", makeDeskEntry({ ...entry, refs: { turnId } }));
  await mount(<InboxPage />);
  now += 1_000;
  await ctrl("Enter");
  await ctrl("Backspace");
  expect(sent()).toEqual([]);
  await act(async () => button("It arrived").click());
  expect(sent()).toEqual([resolve("markDelivered")]);
});

it("a sub-agent on hold opens from the Inbox over the thread that started it", async () => {
  const lineage = { kind: "child", parentThreadId: "thr_P", childTaskId: "dlg_1" };
  put({ ...waiting, thread: { ...waiting.thread, lineage } as unknown as typeof waiting.thread });
  const entry = { id: `held:${threadId}`, kind: "queueHeld", threadId, refs: { turnId } };
  engine.put("deskEntry", makeDeskEntry(entry));
  await mount(<InboxPage />);
  await act(async () => button("Open thread").click());
  expect(history.location.pathname).toBe("/projects/prj_P1/threads/thr_P/agents/thr_A");
  expect(sent()).toEqual([]);
});
