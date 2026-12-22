// @vitest-environment happy-dom
// The file that leaves the app, made the way the dialog makes it: every kind of item is in it, it loads
// and runs nothing, and what people and agents wrote stays text.
import type { MythraClient } from "@mythra/client";
import {
  FakeEngine,
  makeItem,
  makeRequest,
  makeThread,
  TEST_TIME,
} from "@mythra/client/test-support";
import { Item } from "@mythra/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import type { ShareOptions } from "./gather.ts";
import { type SharedPage, useSharedPage } from "./useSharedPage.tsx";

// This page runs no frames: a visual's frame answers with the document it was given.
vi.mock("../visuals/index.ts", async (original) => {
  const docs = new Map<HTMLIFrameElement, string>();
  const say = (frame: HTMLIFrameElement, data: object) =>
    window.dispatchEvent(
      new MessageEvent("message", { source: frame.contentWindow, origin: "null", data }),
    );
  return {
    ...(await original<typeof import("../visuals/index.ts")>()),
    loadFrameDocument(frame: HTMLIFrameElement, doc: string) {
      docs.set(frame, doc);
      Object.defineProperty(frame, "contentWindow", { value: {} });
      const mythraFrame = /const id="([^"]+)"/.exec(doc)?.[1];
      setTimeout(() => say(frame, { mythraFrame, type: "size", height: 9 }));
    },
    askForSnapshot(frame: HTMLIFrameElement, mythraFrame: string) {
      say(frame, { mythraFrame, type: "snapshot", html: docs.get(frame), height: 9 });
    },
  };
});

const thread = makeThread({ id: "thr_A", title: "Fix <b>it</b>" });
const threadId = thread.id;
const png = { digest: "a".repeat(64), mime: "image/png", size: 4 };
const key = `sk-${"proj-abcdEFGH1234567890abcd"}`;

/** One item of each type, and what the page shows of it. A new type of item doesn't compile here. */
const KINDS: Record<Item["type"], { item: Record<string, unknown>; shows: RegExp }> = {
  user: {
    item: { text: `Look: <img src=x onerror="alert(1)"> ${key}`, origin: "user", attachments: [] },
    shows: /Look: &lt;img src=x onerror="alert\(1\)"&gt; ‹removed›/,
  },
  assistant: {
    item: {
      text: "Said <script>alert(2)</script> [bad](javascript:alert(3)) [good](https://example.com/a)",
      streaming: false,
    },
    shows: /<a [^>]*href="https:\/\/example\.com\/a"[^>]*>good/,
  },
  reasoning: { item: { text: "Thinking it over", streaming: false }, shows: /Thinking it over/ },
  tool: {
    item: {
      tool: "command",
      status: "done",
      title: "pnpm test",
      command: { cmd: "pnpm test", exitCode: 0 },
      outputId: "out_1",
    },
    shows: /<details><summary[\s\S]*pnpm test[\s\S]*42 passed/,
  },
  request: { item: { requestId: "req_A" }, shows: /Allowed[^<]*: <code/ },
  report: {
    item: {
      report: {
        summary: "Report in short",
        verified: [],
        notVerified: [],
        risks: [],
        followUps: [],
      },
    },
    shows: /Report in short/,
  },
  notice: { item: { notice: "info", text: "Something happened" }, shows: /Something happened/ },
  visual: {
    item: {
      title: "A drawing",
      kind: "svg",
      size: 9,
      content:
        '<svg viewBox="0 0 9 9"><rect width="9" onclick="alert(4)"></rect><image href="https://example.com/x.png"></image></svg>',
    },
    shows: /<img [^>]*src="data:image\/svg\+xml[^"]*rect/,
  },
  image: {
    item: { source: "generated", mime: "image/png", blob: png, title: "A photo" },
    shows: /<img [^>]*src="data:image\/png;base64,iVBORw==/,
  },
};

const answered = {
  state: "answered",
  claim: { by: "me", at: TEST_TIME, answer: { kind: "approval", optionId: "allow" } },
};

const drawn: { now?: ReturnType<typeof useSharedPage> | undefined } = {};
function Probe({ options }: { options: ShareOptions }) {
  drawn.now = useSharedPage(threadId, "Fix <b>it</b>", options);
  return drawn.now.drawing;
}

let engine: FakeEngine;
let client: MythraClient | undefined;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => Promise.reject(new Error("No server here")));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  engine = new FakeEngine();
  engine.put("thread", thread);
  engine.put("request", makeRequest({ id: "req_A", threadId }));
  engine.handle("output.read", () => ({ data: "42 passed\n", offset: 0, eof: true }));
  engine.handle("blob.read", () => ({ dataBase64: "iVBORw==", size: 4, mime: "image/png" }));
  Object.entries(KINDS).forEach(([type, { item }], i) => {
    const row = { threadId, turnId: "trn_1", seq: i + 1, id: `itm_${i}`, type, ...item };
    engine.put("item", makeItem(row as never));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client?.close();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function share(options: ShareOptions): Promise<SharedPage> {
  const web = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  client = web;
  drawn.now = undefined;
  web.subscribe("thread", { threadId });
  while (!web.store.getSnapshot().entities.thread.get(threadId))
    await new Promise((r) => setTimeout(r, 1));
  // The engine sends an answered request only to a window that was open for it.
  engine.put("request", makeRequest({ id: "req_A", threadId, rev: 2, ...answered }));
  while (web.store.getSnapshot().entities.request.get("req_A")?.state !== "answered")
    await new Promise((r) => setTimeout(r, 1));
  await act(async () =>
    root.render(
      <EngineContext value={web}>
        <Probe options={options} />
      </EngineContext>,
    ),
  );
  const made = () => drawn.now as ReturnType<typeof useSharedPage> | undefined;
  while (!made()?.page && !made()?.error) await act(() => new Promise((r) => setTimeout(r, 5)));
  const { page, error } = made() ?? {};
  if (!page) throw new Error(error ?? "No page");
  return page;
}

it("has every kind of item, loads and runs nothing, and keeps what was written as text", async () => {
  const page = await share({ work: true, mode: "dark", hideHome: true });
  expect(Object.keys(KINDS).sort()).toEqual(Item.options.map((o) => o.shape.type.value).sort());
  for (const [type, { shows }] of Object.entries(KINDS)) expect(page.html, type).toMatch(shows);

  expect(page.html).toContain("Fix &lt;b&gt;it&lt;/b&gt;</h1>");
  expect(page.html).not.toMatch(/javascript:|<script|%3Cscript|<button|<link/i);
  expect(page.html).not.toMatch(/(?:src|srcset|poster)="(?!data:)|url\(\s*["']?(?!data:|#)/i);
  expect(decodeURIComponent(page.html.match(/data:image\/svg[^"]*/)?.[0] ?? "")).not.toMatch(
    /example|alert/,
  );
  expect(page.html).toMatch(/http-equiv="Content-Security-Policy" content="default-src 'none'/);
  expect(page.html).not.toContain(key);
  expect(page.secrets).toBe(1);
});

it("without work details, keeps the conversation and leaves out the work", async () => {
  const page = await share({ work: false, mode: "light", hideHome: true });
  expect(page.html).toMatch(KINDS.assistant.shows);
  expect(page.html).toMatch(KINDS.visual.shows);
  for (const type of ["reasoning", "tool", "request"] as const)
    expect(page.html, type).not.toMatch(KINDS[type].shows);
  expect(engine.requests.some((r) => r.method === "output.read")).toBe(false);
});

it("shows the passages a message gave feedback on: whole, once, redacted, with their model", async () => {
  // The key crosses the 200th character, where the app's own card stops.
  const text = `See C:\\Users\\sam\\notes.\n${"word ".repeat(34)}${key} and the end`;
  engine.put("turn", {
    ...{ id: "trn_1", rev: 1, threadId, seq: 1, input: { text: "Go" }, origin: "user" },
    ...{ binding: { ...thread.binding, provider: "claude", model: "opus" } },
    ...{ runtime: { generation: 1 }, stopRequested: false, status: "completed" },
    ...{ delivery: "accepted", createdAt: TEST_TIME },
  });
  engine.handle("providers.models", () => ({ models: [{ id: "opus", label: "Opus 5.5" }] }));
  const feedback = [{ itemId: "itm_1", text }];
  const sent = { type: "user", text: "Shorter", origin: "user", attachments: [], feedback };
  engine.put("item", makeItem({ id: "itm_99", threadId, seq: 99, ...sent } as never));

  const page = await share({ work: false, mode: "light", hideHome: true });
  const doc = new DOMParser().parseFromString(page.html, "text/html");
  const [card, ...more] = doc.querySelectorAll('ul[aria-label="Feedback on"] details > summary');
  expect(more).toEqual([]);
  expect(card?.textContent).toMatch(
    /^See ~\\notes\.\n(word ){34}‹removed› and the endOpus 5\.5's reply, /,
  );
  expect(page.html).not.toMatch(/sk-proj|sam/);
  expect(page.secrets).toBe(2); // this one and the first message's
});
