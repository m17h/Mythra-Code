// Subscriptions (protocol.md §3): catch-up from the watermark after a reconnect, a fresh snapshot
// after an engine restart or a delta gap, and one engine subscription shared by many consumers.
import { afterEach, describe, expect, it } from "vitest";
import { connectToFake, itemOf, settle, waitFor } from "../test-support/harness.ts";
import { FakeEngine, makeDeskEntry, makeItem, makeThread } from "../test-support/index.ts";
import type { MythraClient } from "./client.ts";
import { selectDesk, selectThreadItems } from "./selectors.ts";
import type { ClientState } from "./store.ts";

const T = "thr_T1";
const KEY = `thread:${T}`;

let client: MythraClient | undefined;

const textOf = (s: ClientState, itemId: string) =>
  (itemOf(s, itemId) as { text?: string } | undefined)?.text;
afterEach(() => client?.close());

const itemIds = (c: MythraClient) =>
  selectThreadItems(c.store.getSnapshot(), T).items.map((i) => i.id);

const subOpens = (engine: FakeEngine) =>
  engine.requests.filter((r) => r.method === "sub.open").map((r) => r.params);

async function liveThread(engine: FakeEngine) {
  engine.put("thread", makeThread({ id: T }));
  engine.put("item", makeItem({ id: "itm_1", threadId: T, seq: 1, text: "one" }));
  ({ client } = connectToFake(engine));
  client.subscribe("thread", { threadId: T });
  await waitFor(client, (s) => s.topics.get(KEY)?.phase === "live");
  return client;
}

describe("subscriptions", () => {
  it("resubscribes from the last watermark after a reconnect and catches up", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.appendText("itm_1", " more");
    await waitFor(c, (s) => textOf(s, "itm_1") === "one more");
    const watermark = engine.watermark;

    engine.dropConnections();
    await waitFor(c, (s) => s.connection.phase === "reconnecting");
    expect(c.store.getSnapshot().topics.get(KEY)?.phase).toBe("stale");
    engine.put("item", makeItem({ id: "itm_2", threadId: T, seq: 2, text: "two" }));

    await waitFor(c, (s) => s.connection.phase === "ready" && !!itemOf(s, "itm_2"));
    expect(subOpens(engine).at(-1)?.since).toBe(watermark);
    expect(itemIds(c)).toEqual(["itm_1", "itm_2"]);
    expect(textOf(c.store.getSnapshot(), "itm_1")).toBe("one more");
  });

  // "Stale" means the last known state is on screen. Without one, the Inbox said nothing was waiting.
  it("is still opening when the connection drops before its first snapshot", async () => {
    const engine = new FakeEngine();
    engine.put("deskEntry", makeDeskEntry({ id: "desk_1" }));
    ({ client } = connectToFake(engine));
    await waitFor(client, (s) => s.connection.phase === "ready");
    client.subscribe("desk");
    engine.dropConnections();
    await waitFor(client, (s) => s.connection.phase === "reconnecting");
    expect(client.store.getSnapshot().topics.get("desk")?.phase).toBe("opening");
    await waitFor(client, (s) => s.topics.get("desk")?.phase === "live");
    expect(selectDesk(client.store.getSnapshot()).map((e) => e.id)).toEqual(["desk_1"]);
  });

  it("takes a fresh snapshot after an engine restart and drops what's gone", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.restart();
    engine.world.delete("item", "itm_1");
    engine.world.set("item", "itm_3", makeItem({ id: "itm_3", threadId: T, seq: 3 }));
    await waitFor(c, (s) => !!itemOf(s, "itm_3"));
    expect(itemIds(c)).toEqual(["itm_3"]);
  });

  it("resnapshots on a delta gap", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.skipNextDelta(KEY);
    engine.put("item", makeItem({ id: "itm_2", threadId: T, seq: 2 }));
    engine.put("item", makeItem({ id: "itm_3", threadId: T, seq: 3 }));

    await waitFor(c, (s) => !!itemOf(s, "itm_2") && !!itemOf(s, "itm_3"));
    const opens = subOpens(engine);
    expect(opens).toHaveLength(2);
    expect(opens[1]?.since).toBeUndefined();
    expect(engine.requests.some((r) => r.method === "sub.close")).toBe(true);
    await settle();
    expect(engine.openSubscriptions(KEY)).toBe(1);

    // The new subscription's deltas apply normally.
    engine.put("item", makeItem({ id: "itm_4", threadId: T, seq: 4 }));
    await waitFor(c, (s) => !!itemOf(s, "itm_4"));
    expect(itemIds(c)).toEqual(["itm_1", "itm_2", "itm_3", "itm_4"]);
  });

  // The UI applies deltas once a frame. Anything else that arrives has to find the earlier ones
  // applied: text added again onto a newer snapshot would show twice, and code that awaits a
  // command reads the store right after.
  it("applies waiting deltas as one change, before whatever arrives after them", async () => {
    const engine = new FakeEngine();
    engine.put("thread", makeThread({ id: T }));
    engine.put("item", makeItem({ id: "itm_1", threadId: T, seq: 1, text: "one" }));
    let frame = () => {};
    ({ client } = connectToFake(engine, {
      schedule: (apply) => {
        frame = apply;
      },
    }));
    const c = client;
    const text = () => textOf(c.store.getSnapshot(), "itm_1");
    c.subscribe("thread", { threadId: T });
    await waitFor(c, (s) => s.topics.get(KEY)?.phase === "live");
    let changes = 0;
    c.store.subscribe(() => changes++);

    engine.appendText("itm_1", " two");
    engine.put("item", makeItem({ id: "itm_2", threadId: T, seq: 2 }));
    engine.appendText("itm_1", " three");
    await settle();
    expect(changes).toBe(0);
    frame();
    expect(changes).toBe(1);
    expect(text()).toBe("one two three");
    expect(itemIds(c)).toEqual(["itm_1", "itm_2"]);

    engine.appendText("itm_1", " four");
    engine.handle("thread.items", () => ({ items: [], hasMore: false }));
    await c.call("thread.items", { threadId: T });
    expect(text()).toBe("one two three four");

    engine.appendText("itm_1", " five");
    engine.resnapshot(KEY);
    await waitFor(c, () => text()?.endsWith("five") === true);
    frame();
    expect(text()).toBe("one two three four five");

    engine.appendText("itm_1", " six");
    await settle();
    engine.dropConnections();
    engine.appendText("itm_1", " seven");
    await waitFor(c, () => text()?.endsWith("seven") === true);
    frame();
    expect(text()).toBe("one two three four five six seven");
    expect(subOpens(engine)).toHaveLength(2); // caught up from the last delta it had
  });

  it("applies an engine resnapshot (overflow) and keeps going", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.world.delete("item", "itm_1");
    engine.world.set("item", "itm_9", makeItem({ id: "itm_9", threadId: T, seq: 9 }));
    engine.resnapshot(KEY);
    await waitFor(c, (s) => !!itemOf(s, "itm_9") && !itemOf(s, "itm_1"));
    engine.put("item", makeItem({ id: "itm_10", threadId: T, seq: 10 }));
    await waitFor(c, (s) => !!itemOf(s, "itm_10"));
  });

  it("shares one engine subscription between consumers and closes it after the last", async () => {
    const engine = new FakeEngine();
    engine.put("deskEntry", makeDeskEntry({ id: "desk_1" }));
    engine.put("deskEntry", makeDeskEntry({ id: "desk_2" }));
    ({ client } = connectToFake(engine));
    const a = client.subscribe("desk");
    const b = client.subscribe("desk");
    await waitFor(client, (s) => s.topics.get("desk")?.phase === "live");
    expect(subOpens(engine)).toHaveLength(1);
    expect(engine.openSubscriptions("desk")).toBe(1);

    a.unsubscribe();
    a.unsubscribe(); // a second call doesn't release b's reference
    await settle();
    expect(engine.openSubscriptions("desk")).toBe(1);
    expect(selectDesk(client.store.getSnapshot()).map((e) => e.id)).toEqual(["desk_1", "desk_2"]);

    b.unsubscribe();
    await settle();
    expect(engine.openSubscriptions("desk")).toBe(0);
    expect(client.store.getSnapshot().topics.has("desk")).toBe(false);
    expect(selectDesk(client.store.getSnapshot())).toEqual([]);
  });
});
