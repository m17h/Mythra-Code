// @vitest-environment happy-dom
// The composer's real risks: a draft leaking between threads or lost while the engine is away,
// a fast double Enter sending twice, Ctrl+Enter's two meanings (steer with text, allow when empty;
// a quick second press never allows the next request unread),
// and Enter while the @ file picker is open sending a half-typed message instead of picking.
import type { MythraClient } from "@mythra/client";
import {
  FAKE_CAPABILITIES,
  FakeEngine,
  makeRequest,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { SEEN_MS } from "../requestKeys.ts";
import { Composer } from "./Composer.tsx";

const provider = {
  id: "claude",
  status: "ready",
  minVersion: "1.0.0",
  auth: { billing: "subscription", label: "Claude Max", fingerprint: "fp0" },
  isolated: false,
  capabilities: {
    steer: true,
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    images: true,
    permissionModes: [
      { id: "default", label: "Default", level: "ask" },
      { id: "acceptEdits", label: "Accept edits", level: "autoEdit" },
    ],
    efforts: ["low", "high"],
    mythraTools: true,
    nativeSubagents: true,
    skills: "native",
  },
};
const A = makeThread({ id: "thr_A" });
const B = makeThread({ id: "thr_B", title: "B thread" });
const turn = {
  id: "trn_T1",
  rev: 1,
  threadId: A.id,
  seq: 1,
  input: { text: "first" },
  binding: A.binding,
  origin: "user",
  status: "running",
  delivery: "accepted",
  stopRequested: false,
  runtime: { generation: 1 },
  createdAt: TEST_TIME,
};

let engine: FakeEngine;
let client: MythraClient | undefined;
let root: Root;
let host: HTMLDivElement;
const drafts = new Map<string, { text: string; attachments: unknown[]; draftRev: number }>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: [...FAKE_CAPABILITIES, "fileMentions"] });
  engine.put("provider", provider);
  engine.put("thread", A);
  engine.put("thread", B);
  drafts.clear();
  engine.handle("draft.set", (args) => {
    const id = String(args.threadId);
    const draftRev = (drafts.get(id)?.draftRev ?? 0) + 1;
    const draft = { text: String(args.text), attachments: args.attachments as unknown[], draftRev };
    drafts.set(id, draft);
    engine.put("draft", { threadId: id, ...draft, updatedAt: TEST_TIME, updatedBy: "me" });
    return { draftRev };
  });
  engine.handle("providers.models", () => ({
    models: [{ id: "claude-opus-5-5", provider: "claude", label: "Opus 5.5", default: true }],
  }));
  engine.handle("turn.send", () => ({ queueEntryId: "que_Q1" }));
  engine.handle("turn.steer", () => ({}));
  engine.handle("request.answer", ({ requestId }, ctx) => {
    ctx.update("request", String(requestId), { state: "claimed" });
    return { state: "claimed" };
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client?.close();
  client = undefined;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(threadId = A.id) {
  const c =
    client ??
    connectWeb(async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }), {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    });
  client = c;
  await act(async () => {
    root.render(
      <EngineContext value={c}>
        <Composer key={threadId} threadId={threadId} />
      </EngineContext>,
    );
  });
  await act(() => waitFor(c, (s) => s.topics.get(`thread:${threadId}`)?.phase === "live"));
  return c;
}

const field = () => {
  const el = host.querySelector("textarea");
  if (!el) throw new Error("No composer field");
  return el;
};

function type(text: string) {
  const el = field();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function key(init: KeyboardEventInit) {
  field().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

const calls = (method: string) => engine.requests.filter((r) => r.method === method);

async function until(ok: () => boolean) {
  while (!ok()) await act(() => new Promise((r) => setTimeout(r, 5)));
}
const options = () => [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);

it("keeps each thread's draft to itself, and keeps what was typed while the engine was away", async () => {
  const c = await mount(A.id);
  await act(async () => type("for A"));
  await mount(B.id);
  expect(field().value).toBe("");
  await act(async () => type("for B"));
  await mount(A.id);
  expect(field().value).toBe("for A");
  expect(drafts.get(A.id)?.text).toBe("for A");
  expect(drafts.get(B.id)?.text).toBe("for B");

  // The engine goes away mid-edit: typing still works, and the text is saved once it's back.
  await act(async () => {
    engine.restart();
    await waitFor(c, (s) => s.connection.phase !== "ready");
    type("for A, offline");
  });
  expect(field().value).toBe("for A, offline");
  await act(() => waitFor(c, (s) => s.topics.get(`thread:${A.id}`)?.phase === "live"));
  await act(() => waitFor(c, () => drafts.get(A.id)?.text === "for A, offline"));
  expect(field().value).toBe("for A, offline");
});

it("sends once on a fast double Enter, then clears the draft", async () => {
  const c = await mount();
  await act(async () => type("ship it"));
  await act(async () => {
    key({ key: "Enter" });
    key({ key: "Enter" });
  });
  await act(() => waitFor(c, () => drafts.get(A.id)?.text === ""));
  // Enter again on whatever is left (nothing) sends nothing more.
  await act(async () => key({ key: "Enter" }));
  expect(calls("turn.send")).toHaveLength(1);
  expect(calls("turn.send")[0]?.params).toMatchObject({
    args: { threadId: A.id, input: { text: "ship it" } },
  });
  expect(field().value).toBe("");
});

it("Ctrl+Enter steers with text, and allows the request in front of you when empty", async () => {
  engine.put("turn", turn);
  engine.put("thread", { ...A, activeTurnId: turn.id, activity: "running", rev: 2 });
  engine.put("request", makeRequest({ id: "req_A", threadId: A.id, turnId: turn.id, rev: 3 }));
  const now = performance.now.bind(performance);
  let skipped = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now() + skipped);
  const c = await mount();

  await act(async () => type("use the other branch"));
  await act(async () => key({ key: "Enter", ctrlKey: true }));
  await act(() => waitFor(c, () => drafts.get(A.id)?.text === ""));
  expect(calls("turn.send")).toHaveLength(0);
  expect(calls("turn.steer")[0]?.params).toMatchObject({
    args: { threadId: A.id, turnId: turn.id, input: { text: "use the other branch" } },
  });

  // Empty field: allow once, for the exact revision shown; a held key answers nothing more.
  skipped += SEEN_MS;
  await act(async () => {
    key({ key: "Enter", ctrlKey: true });
    key({ key: "Enter", ctrlKey: true, repeat: true });
  });
  await act(() => waitFor(c, (s) => s.entities.request.get("req_A")?.state === "claimed"));
  expect(calls("request.answer")).toHaveLength(1);
  expect(calls("request.answer")[0]?.params).toMatchObject({
    cmd: { expectRev: 3 },
    args: { requestId: "req_A", answer: { kind: "approval", optionId: "allow" } },
  });
  expect(calls("turn.steer")).toHaveLength(1);

  // The next request comes in front: a quick press leaves it alone, one after a moment allows it.
  engine.put("request", makeRequest({ id: "req_B", threadId: A.id, turnId: turn.id, rev: 4 }));
  await act(() => waitFor(c, (s) => s.entities.request.has("req_B")));
  await act(async () => key({ key: "Enter", ctrlKey: true }));
  await act(() => new Promise((r) => setTimeout(r, 20)));
  expect(calls("request.answer")).toHaveLength(1);
  skipped += SEEN_MS;
  await act(async () => key({ key: "Enter", ctrlKey: true }));
  await act(() => waitFor(c, (s) => s.entities.request.get("req_B")?.state === "claimed"));
  expect(calls("request.answer")).toHaveLength(2);
});

it("@ opens the file picker: Esc closes it, Enter picks the active file, and only then sends", async () => {
  engine.handle("files.search", ({ query }) => ({
    files: ["apps/web/Box.tsx", "design notes/Box ideas.md"]
      .filter((path) => path.toLowerCase().includes(String(query)))
      .map((path) => ({ path })),
    truncated: false,
  }));
  const c = await mount();
  await act(async () => {
    field().focus();
    type("compare @bo");
  });
  await until(() => options().length === 2);
  expect(calls("files.search")[0]?.params).toMatchObject({ threadId: A.id, query: "bo" });
  await act(async () => key({ key: "Escape" }));
  expect(options()).toEqual([]);

  await act(async () => type("compare @bo with @bo"));
  await until(() => options().length === 2);
  await act(async () => key({ key: "ArrowDown" }));
  await act(async () => key({ key: "Enter" }));
  expect(field().value).toBe('compare @bo with @"design notes/Box ideas.md" ');
  expect(options()).toEqual([]);
  expect(calls("turn.send")).toHaveLength(0);

  await act(async () => key({ key: "Enter" }));
  await act(() => waitFor(c, () => drafts.get(A.id)?.text === ""));
  expect(calls("turn.send")[0]?.params).toMatchObject({
    args: { input: { text: 'compare @bo with @"design notes/Box ideas.md"' } },
  });
});
