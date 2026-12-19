// Subscriptions (protocol.md §3): catch-up from the watermark after a reconnect, a fresh snapshot
// after an engine restart or a delta gap, and one engine subscription shared by many consumers.
import { afterEach, describe, expect, it } from "vitest";
import { connectToFake, settle, waitFor } from "../test-support/harness.ts";
import { FakeEngine, makeDeskEntry, makeItem, makeThread } from "../test-support/index.ts";
import type { MythraClient } from "./client.ts";
import { selectDesk, selectThreadItems } from "./selectors.ts";
import type { ClientState } from "./store.ts";

const T = "thr_T1";
const KEY = `thread:${T}`;

let client: MythraClient | undefined;

const textOf = (s: ClientState, itemId: string) =>
  (s.entities.item.get(itemId) as { text?: string } | undefined)?.text;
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

    await waitFor(c, (s) => s.connection.phase === "ready" && s.entities.item.has("itm_2"));
    expect(subOpens(engine).at(-1)?.since).toBe(watermark);
    expect(itemIds(c)).toEqual(["itm_1", "itm_2"]);
    expect(textOf(c.store.getSnapshot(), "itm_1")).toBe("one more");
  });

  it("takes a fresh snapshot after an engine restart and drops what's gone", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.restart();
    engine.world.delete("item", "itm_1");
    engine.world.set("item", "itm_3", makeItem({ id: "itm_3", threadId: T, seq: 3 }));
    await waitFor(c, (s) => s.entities.item.has("itm_3"));
    expect(itemIds(c)).toEqual(["itm_3"]);
  });

  it("resnapshots on a delta gap", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.skipNextDelta(KEY);
    engine.put("item", makeItem({ id: "itm_2", threadId: T, seq: 2 }));
    engine.put("item", makeItem({ id: "itm_3", threadId: T, seq: 3 }));

    await waitFor(c, (s) => s.entities.item.has("itm_2") && s.entities.item.has("itm_3"));
    const opens = subOpens(engine);
    expect(opens).toHaveLength(2);
    expect(opens[1]?.since).toBeUndefined();
    expect(engine.requests.some((r) => r.method === "sub.close")).toBe(true);
    await settle();
    expect(engine.openSubscriptions(KEY)).toBe(1);

    // The new subscription's deltas apply normally.
    engine.put("item", makeItem({ id: "itm_4", threadId: T, seq: 4 }));
    await waitFor(c, (s) => s.entities.item.has("itm_4"));
    expect(itemIds(c)).toEqual(["itm_1", "itm_2", "itm_3", "itm_4"]);
  });

  it("applies an engine resnapshot (overflow) and keeps going", async () => {
    const engine = new FakeEngine();
    const c = await liveThread(engine);
    engine.world.delete("item", "itm_1");
    engine.world.set("item", "itm_9", makeItem({ id: "itm_9", threadId: T, seq: 9 }));
    engine.resnapshot(KEY);
    await waitFor(c, (s) => s.entities.item.has("itm_9") && !s.entities.item.has("itm_1"));
    engine.put("item", makeItem({ id: "itm_10", threadId: T, seq: 10 }));
    await waitFor(c, (s) => s.entities.item.has("itm_10"));
  });

  it("shares one engine subscription between consumers and closes it after the last", async () => {
    const engine = new FakeEngine();
    engine.put("deskEntry", makeDeskEntry({ id: "desk_1" }));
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
    expect(selectDesk(client.store.getSnapshot()).map((e) => e.id)).toEqual(["desk_1"]);

    b.unsubscribe();
    await settle();
    expect(engine.openSubscriptions("desk")).toBe(0);
    expect(client.store.getSnapshot().topics.has("desk")).toBe(false);
    expect(selectDesk(client.store.getSnapshot())).toEqual([]);
  });
});
