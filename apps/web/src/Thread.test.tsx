// @vitest-environment happy-dom
import { type MythraClient, selectThreadItems } from "@mythra/client";
import {
  FakeEngine,
  makeChildTask,
  makeItem,
  makeRequest,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "./data/connect.ts";
import { EngineContext } from "./data/hooks.ts";
import { Thread } from "./Thread.tsx";

const thread = makeThread({ id: "thr_A" });
const threadId = thread.id;
const key = `thread:${threadId}`;
const request = makeRequest({ id: "req_A", threadId, rev: 7 });
let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("thread", thread);
  engine.handle("request.answer", ({ requestId }, ctx) => {
    ctx.update("request", String(requestId), { state: "claimed" });
    return { state: "claimed" };
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

function connect() {
  client = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
}

const view = () => (
  <EngineContext value={client}>
    <Thread threadId={threadId} projectId={thread.projectId} />
  </EngineContext>
);

async function mount() {
  connect();
  await act(async () => root.render(view()));
  expect(client.store.getSnapshot().topics.get(key)?.phase).toBe("live");
  expect(engine.openSubscriptions(key)).toBe(1);
}

function button(text: string) {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent === text);
  if (!found) throw new Error(`No button ${text}`);
  return found;
}

// The agents panel knows a thread that has sub-agents before its conversation is here. Its timeline,
// drawn empty first, then slid in all of it: from the top, very quickly, to the bottom.
it("doesn't draw a conversation until it has it", async () => {
  engine.put("item", makeItem({ threadId, seq: 1, id: "itm_1", text: "Hello" }));
  engine.put(
    "childTask",
    makeChildTask({ id: "dlg_1", parentThreadId: threadId, childThreadId: "thr_B" }),
  );
  connect();
  client.subscribe("agents");
  await waitFor(client, (s) => s.entities.thread.has(threadId));
  const timeline = () => host.querySelector("[data-conversation-scroll]");
  act(() => root.render(view()));
  expect(timeline()).toBeNull();
  await act(async () => {});
  expect(timeline()).not.toBeNull();
});

it("pages from the oldest item, and a resnapshot wins over a page in flight", async () => {
  for (let seq = 1; seq <= 104; seq++)
    engine.put("item", makeItem({ threadId, seq, id: `itm_${seq}`, text: String(seq) }));
  await mount();
  const page = () => selectThreadItems(client.store.getSnapshot(), threadId);
  expect(page().items[0]?.seq).toBe(5);
  await act(async () => {
    button("Load older messages").click();
    engine.resnapshot(key);
  });
  expect(page().items[0]?.seq).toBe(5);
  await act(async () => button("Load older messages").click());
  expect(page().items.map((i) => i.seq)).toEqual(Array.from({ length: 104 }, (_, i) => i + 1));
  expect(page().hasMore).toBe(false);
});

it("preserves newer edits and attachments, then restores the engine draft in a fresh window", async () => {
  const draft = {
    threadId,
    draftRev: 5,
    text: "initial",
    attachments: [{ digest: "a".repeat(64), mime: "image/png", size: 4 }],
    updatedAt: TEST_TIME,
    updatedBy: "me",
  };
  engine.put("draft", draft);
  engine.handle("draft.set", (args) => {
    draft.draftRev++;
    engine.put("draft", { ...draft, ...args });
    return { draftRev: draft.draftRev };
  });
  await mount();
  const field = host.querySelector("textarea");
  if (!field) throw new Error("No draft");
  expect(field.value).toBe("initial");
  await act(async () => {
    for (const text of ["a", "ab", "abc"]) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  expect(engine.world.get("draft", threadId)).toMatchObject({
    text: "abc",
    attachments: draft.attachments,
  });
  await act(async () => root.render(null));
  client.close();
  await mount();
  expect(host.querySelector("textarea")?.value).toBe("abc");
});

it("claims the displayed revision once across double click and a lost reply", async () => {
  engine.put("request", request);
  engine.loseNextResponse("request.answer");
  await mount();
  await act(async () => {
    const allow = button("Allow once");
    allow.click();
    allow.click();
    await waitFor(client, (s) => s.connection.phase === "reconnecting");
    await waitFor(client, (s) => s.topics.get(key)?.phase === "live");
  });
  const answers = engine.requests.filter((r) => r.method === "request.answer");
  expect(answers).toHaveLength(2);
  expect(answers[0]?.params).toEqual(answers[1]?.params);
  expect(answers[0]?.params).toMatchObject({
    cmd: { expectRev: 7 },
    args: { answer: { kind: "approval", optionId: "allow" } },
  });
  expect(engine.executed).toHaveLength(1);
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
});

it("never offers allow for a newer permission kind, even with misleading labels", async () => {
  engine.put("request", {
    ...request,
    kind: "future",
    prompt: { kind: "future" },
    options: [
      { id: "x", kind: "allow", label: "Deny" },
      { id: "y", kind: "deny", label: "Allow" },
    ],
  });
  await mount();
  expect(host.textContent).toContain("Unsupported request");
  expect([...host.querySelectorAll("fieldset button")].map((b) => b.textContent)).toEqual(["Deny"]);
  await act(async () => button("Deny").click());
  expect(engine.requests.find((r) => r.method === "request.answer")?.params).toMatchObject({
    args: { answer: { kind: "approval", optionId: "y" } },
  });
  await act(async () => {
    engine.put("request", { ...request, rev: 9, kind: "future", options: [] });
  });
  expect(host.querySelector("fieldset button")).toBeNull();
});

it("says a restart left a message unconfirmed, and doesn't send it again by itself", async () => {
  await mount();
  await act(async () => {
    engine.restart();
    engine.put("turn", {
      ...{ id: "trn_T1", rev: 2, threadId, seq: 1, input: { text: "Fix it" }, origin: "user" },
      ...{ binding: thread.binding, runtime: { generation: 1 }, stopRequested: false },
      ...{ status: "unresolved", delivery: "unknown", createdAt: TEST_TIME },
    });
    engine.put("thread", {
      ...{ ...thread, activeTurnId: "trn_T1", activity: "unresolved" },
      hold: { reason: "deliveryUnknown", since: TEST_TIME, turnId: "trn_T1" },
    });
    await waitFor(client, (s) => s.entities.thread.get(threadId)?.activity === "unresolved");
  });
  expect(host.textContent).toContain("Mythra can't tell whether the agent got this message");
  expect(engine.executed).toEqual([]);
});
