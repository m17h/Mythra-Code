import { type SocketLike, selectThreadItems } from "@mythra/client";
import { FakeEngine, makeItem, makeThread, waitFor } from "@mythra/client/test-support";
import { afterEach, expect, it, vi } from "vitest";
import { beforeNextFrame, connectWeb } from "./connect.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// A hidden or covered window gets no animation frames. Deltas that only waited for one would pile up
// unseen, and the notifications that read the store with them.
it("applies what arrived when the window gets no frames", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const page = { hidden: false };
  vi.stubGlobal("document", page);
  let frame: (() => void) | null = null;
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    frame = run;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frame = null;
  });
  let applied = 0;
  const apply = () => {
    applied++;
  };

  beforeNextFrame(apply);
  expect(applied).toBe(0);
  (frame as (() => void) | null)?.();
  vi.runAllTimers();
  expect(applied).toBe(1); // the frame came, so the timer behind it is off

  beforeNextFrame(apply);
  vi.runAllTimers(); // no frame comes
  expect(applied).toBe(2);
  expect(frame).toBeNull();

  page.hidden = true;
  beforeNextFrame(apply);
  expect(applied).toBe(3);
});

// Duplicate a live text frame, then corrupt an entire catch-up sequence.
// Appending even the valid prefix before noticing the gap would expose wrong text.
it("binds each ticket to its port and applies only ordered, non-duplicate changes", async () => {
  const engine = new FakeEngine();
  const threadId = "thr_T";
  engine.put("thread", makeThread({ id: threadId }));
  engine.put("item", makeItem({ threadId, id: "itm_1", seq: 1, text: "A", streaming: true }));
  const urls: string[] = [];
  const seen = new Set<string>();
  let port = 8010;
  const client = connectWeb(
    async () => ({ wsUrl: `ws://127.0.0.1:${port}/ws`, ticket: engine.issueTicket() }),
    {
      backoff: { initialMs: 1, jitter: 0 },
      schedule: (apply) => apply(), // every state counts here, not one per frame
      createSocket(url) {
        urls.push(url);
        const socket = engine.createSocket(url);
        // Wrap the fake's delivery, leaving the real client and engine in charge of framing.
        let receive: SocketLike["onmessage"] = null;
        Object.defineProperty(socket, "onmessage", {
          set(callback: SocketLike["onmessage"]) {
            receive = callback;
          },
          get: () => (event: { data: unknown }) => {
            const frame = JSON.parse(String(event.data));
            if (frame.result?.mode === "catchUp") {
              frame.result.deltas.reverse();
              receive?.({ data: JSON.stringify(frame) });
              return;
            }
            receive?.(event);
            if (frame.method === "sub.delta") receive?.(event);
          },
        });
        return socket;
      },
    },
  );
  const sub = client.subscribe("thread", { threadId });
  const observe = () => {
    const item = selectThreadItems(client.store.getSnapshot(), threadId).items[0];
    if (item?.type === "assistant") seen.add(item.text);
  };
  const stop = client.store.subscribe(observe);
  try {
    await waitFor(client, (s) => s.topics.get(sub.key)?.phase === "live");
    engine.appendText("itm_1", "B");
    await waitFor(client, () => seen.has("AB"));
    const watermark = engine.watermark;
    port++;
    engine.dropConnections();
    await waitFor(client, (s) => s.connection.phase === "reconnecting");
    engine.appendText("itm_1", "C");
    engine.appendText("itm_1", "D");
    await waitFor(client, (s) => s.topics.get(sub.key)?.phase === "live");
    expect(urls).toEqual(["ws://127.0.0.1:8010/ws", "ws://127.0.0.1:8011/ws"]);
    expect(
      engine.requests.filter((r) => r.method === "sub.open").map((r) => r.params.since),
    ).toEqual([undefined, watermark, undefined]);
    expect([...seen]).toEqual(["A", "AB", "ABCD"]);
  } finally {
    stop();
    sub.unsubscribe();
    client.close();
  }
});
