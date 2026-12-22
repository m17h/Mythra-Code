// @vitest-environment happy-dom
// Feedback's real risks: a passage attached twice, lost when you switch threads, or left out of what's
// sent; text that isn't the agent's own quoted as if it were; a passage that can't be found again; and
// copy or paste eaten by the shortcut's key handler or by the image paste.
import type { MythraClient } from "@mythra/client";
import {
  FAKE_CAPABILITIES,
  FakeEngine,
  makeItem,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import type { FeedbackPassage } from "@mythra/protocol";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Composer } from "../composer/Composer.tsx";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { FeedbackButton } from "./FeedbackButton.tsx";
import { findPassage, pick } from "./passage.ts";

const A = makeThread({ id: "thr_A" });
const B = makeThread({ id: "thr_B", title: "B thread" });

let engine: FakeEngine;
let client: MythraClient | undefined;
let root: Root;
let host: HTMLDivElement;
const drafts = new Map<string, { text: string; feedback?: FeedbackPassage[]; draftRev: number }>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: [...FAKE_CAPABILITIES, "feedback"] });
  engine.put("thread", A);
  engine.put("thread", B);
  drafts.clear();
  engine.handle("draft.set", (args) => {
    const id = String(args.threadId);
    const draftRev = (drafts.get(id)?.draftRev ?? 0) + 1;
    const { threadId: _, ...rest } = args;
    const draft = { ...(rest as { text: string; feedback?: FeedbackPassage[] }), draftRev };
    drafts.set(id, draft);
    engine.put("draft", { threadId: id, ...draft, updatedAt: TEST_TIME, updatedBy: "me" });
    return { draftRev };
  });
  engine.handle("providers.models", () => ({ models: [] }));
  engine.handle("turn.send", () => ({ queueEntryId: "que_Q1" }));
});

afterEach(async () => {
  document.getSelection()?.removeAllRanges();
  await act(async () => root.unmount());
  client?.close();
  client = undefined;
  host.remove();
  vi.unstubAllGlobals();
});

/** A conversation's reply beside its composer, without the timeline (it needs a real layout). */
function Conversation({ threadId }: { threadId: typeof A.id }) {
  const view = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  return (
    <>
      <section ref={view}>
        <div ref={scroller}>
          <div data-reply="itm_1">
            <p>Dark mode is in.</p>
            <p>Tests pass.</p>
          </div>
        </div>
        <FeedbackButton threadId={threadId} view={view} scroller={scroller} />
      </section>
      <Composer threadId={threadId} />
    </>
  );
}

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
        <Conversation key={threadId} threadId={threadId} />
      </EngineContext>,
    );
  });
  await act(() => waitFor(c, (s) => s.topics.get(`thread:${threadId}`)?.phase === "live"));
}

async function until(ok: () => boolean) {
  while (!ok()) await act(() => new Promise((r) => setTimeout(r, 5)));
}

const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Feedback");
const cards = () => host.querySelectorAll('ul[aria-label^="Passages"] > li').length;

async function select(paragraph: number) {
  const p = host.querySelectorAll("[data-reply] p")[paragraph] as Element;
  await act(async () => {
    document.getSelection()?.selectAllChildren(p);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await until(() => !!button());
}

function press(key: string, init: KeyboardEventInit = {}) {
  const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
  const e = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e;
}
const give = () => act(async () => void press("F", { ctrlKey: true, shiftKey: true }));

it("attaches a passage once, keeps it with its thread's draft, and sends it with the words", async () => {
  await mount();
  await select(0);
  await give();
  await select(1);
  await act(async () => button()?.click());
  await select(0);
  await give();
  await until(() => cards() === 2);

  await mount(B.id);
  expect(cards()).toBe(0);
  await mount(A.id);
  await until(() => cards() === 2);
  const feedback = [
    { itemId: "itm_1", text: "Dark mode is in." },
    { itemId: "itm_1", text: "Tests pass." },
  ];
  expect(drafts.get(A.id)?.feedback).toEqual(feedback);

  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  const enter = () =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  await act(async () => void enter()); // passages alone: nothing to send yet
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      "Both, please",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void enter());
  await until(() => cards() === 0);
  const sent = engine.requests.filter((r) => r.method === "turn.send");
  expect(sent.map((r) => r.params)).toMatchObject([
    { args: { input: { text: "Both, please", feedback } } },
  ]);
});

it("leaves copy, and every other key, to the page while text is selected", async () => {
  await mount();
  await select(0);
  for (const key of ["c", "v", "x", "a", "f"])
    expect(press(key, { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(press("Escape").defaultPrevented).toBe(true); // puts the button away
});

it("pastes the text when what was copied brings a picture of itself, as Word and Excel do", async () => {
  await mount();
  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  const paste = (text: string) => {
    const e = new Event("paste", { bubbles: true, cancelable: true });
    const files = [new File(["x"], "image.png", { type: "image/png" })];
    Object.assign(e, { clipboardData: { files, getData: () => text } });
    field.dispatchEvent(e);
    return e.defaultPrevented;
  };
  await act(async () => expect(paste("a\tb")).toBe(false));
});

it("quotes only the agent's own words, from one reply, and finds them again", () => {
  host.innerHTML = `<p id="mine">Do it</p>
    <div data-reply="itm_1"><p>Run <b>this</b>:</p><div><button>Copy</button><pre>  a\n    b</pre></div>
      <ul><li>One</li><li>Two</li></ul></div>
    <div data-reply="itm_2"><p>Next</p></div>`;
  const s = document.getSelection() as Selection;
  const [one, two] = host.querySelectorAll("[data-reply]") as unknown as [Element, Element];
  const mine = host.querySelector("#mine") as Element;

  s.setBaseAndExtent(mine, 0, one, one.childNodes.length);
  const text = "Run this:\n\n  a\n    b\n\nOne\nTwo";
  expect(pick(s, host)?.passage).toEqual({ itemId: "itm_1", text });
  expect(findPassage(one, text)?.toString()).toContain("this");

  s.setBaseAndExtent(mine, 0, two, two.childNodes.length);
  expect(pick(s, host)).toBeNull(); // two replies aren't one passage
  s.selectAllChildren(mine);
  expect(pick(s, host)).toBeNull();
});

it("names the model of a reply further up than what's loaded, on a card kept with the draft", async () => {
  engine.handle("providers.models", () => ({ models: [{ id: "opus", label: "Opus 5.5" }] }));
  const { id: threadId } = A;
  engine.put("turn", {
    ...{ id: "trn_old", rev: 1, threadId, seq: 1, input: { text: "Go" }, origin: "user" },
    ...{ binding: { ...A.binding, provider: "claude", model: "opus" } },
    ...{ runtime: { generation: 1 }, stopRequested: false, status: "completed" },
    ...{ delivery: "accepted", createdAt: TEST_TIME },
  });
  for (let seq = 1; seq <= 101; seq++)
    engine.put("item", makeItem({ id: `itm_${seq}`, threadId, seq, turnId: "trn_old" }));
  const feedback = [{ itemId: "itm_1", text: "Dark mode is in." }];
  const draft = { threadId, draftRev: 1, text: "", attachments: [], feedback };
  engine.put("draft", { ...draft, updatedAt: TEST_TIME, updatedBy: "me" });
  await mount();
  await until(() => !!host.querySelector("ul li")?.textContent?.includes("Opus 5.5's reply, "));
});
