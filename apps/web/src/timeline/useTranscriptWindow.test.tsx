// @vitest-environment happy-dom
// At the end of a long thread the older messages are let go. Done while you read them, or while the
// page looks for a passage further up, that takes away what you're looking at, or never finds it.
import { type MythraClient, selectThreadItems } from "@mythra/client";
import { FakeEngine, makeItem, makeThread } from "@mythra/client/test-support";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { showMessage, showPassage, useScrollToPassage } from "../feedback/reveal.ts";
import { Timeline } from "./Timeline.tsx";

const { id: threadId } = makeThread({ id: "thr_A" });
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Nothing is laid out here: every element is 500 px high, and the conversation as high as its list.
  for (const height of ["clientHeight", "offsetHeight"] as const)
    vi.spyOn(HTMLElement.prototype, height, "get").mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return Number.parseFloat((this.firstElementChild as HTMLElement | null)?.style.height ?? "");
  });
  const engine = new FakeEngine();
  engine.put("thread", makeThread({ id: "thr_A" }));
  for (let seq = 1; seq <= 450; seq++)
    engine.put(
      "item",
      makeItem({ threadId, seq, id: `itm_${seq}`, text: seq === 12 ? "message twelve" : `${seq}` }),
    );
  client = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    { createSocket: engine.createSocket, logger: { warn: () => {} } },
  );
  client.subscribe("thread", { threadId });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(inApp(<Timeline threadId={threadId} />)));
  expect(held()).toBe(100);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  client.close();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const inApp = (ui: ReactNode) => <EngineContext value={client}>{ui}</EngineContext>;
const held = () => selectThreadItems(client.store.getSnapshot(), threadId).items.length;
const older = () => act(async () => client.loadOlderItems(threadId));
const later = () => act(async () => void vi.advanceTimersByTime(2_000));
const scroller = () => host.querySelector("[data-conversation-scroll]") as HTMLElement;
const toEnd = () =>
  act(async () => {
    scroller().scrollTop = scroller().scrollHeight;
    scroller().dispatchEvent(new Event("scroll"));
  });

it("lets go of older messages at the end, and not while you read them", async () => {
  await act(
    async () =>
      void scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true })),
  );
  await older();
  await older();
  await later();
  expect(held()).toBe(300);
  // Back at the end, by any means.
  await toEnd();
  await later();
  expect(held()).toBeLessThan(200);
});

it("brings a message that a search found far up, with everything after it", async () => {
  const asked = vi.spyOn(client, "loadOlderItems");
  await act(async () =>
    showMessage({ threadId, itemId: "itm_12", seq: 12, texts: ["message twelve"] }),
  );
  // The page would say it scrolled; this one doesn't.
  const lit = () =>
    act(async () => {
      scroller().dispatchEvent(new Event("scroll"));
      return host.querySelector('[class*="light"]');
    });
  await vi.waitUntil(lit);
  expect(host.textContent).toContain("message twelve");
  expect(held()).toBeGreaterThanOrEqual(439);
  // All the pages at once, not one for each time it's drawn.
  expect(asked).toHaveBeenCalledOnce();
});

/** The part of the timeline that looks for a passage. */
function Looking() {
  const t = { threadId, rows: [], live: true, hasMore: true, loadOlder: null };
  useScrollToPassage({ ...t, leave() {}, scrollTo() {} });
  return null;
}

it("keeps what it loads while it looks for a passage further up", async () => {
  await act(async () => root.render(inApp(<Looking />)));
  await older();
  await older();
  act(() => showPassage(threadId, { itemId: "itm_1", text: "1" } as never));
  client.trimItems(threadId);
  expect(held()).toBe(300);
});
