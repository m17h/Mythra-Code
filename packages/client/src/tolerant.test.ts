// A newer engine (protocol NOTES.md "Strictness"): unknown enum values, variants, entity types and
// op kinds don't break a snapshot or a delta; they read as "unknown" and are logged once.
import { afterEach, describe, expect, it } from "vitest";
import { connectToFake, settle, waitFor } from "../test-support/harness.ts";
import { FakeEngine, makeItem, makeThread } from "../test-support/index.ts";
import type { MythraClient } from "./client.ts";
import { selectThreadItems } from "./selectors.ts";
import type { ClientState } from "./store.ts";

const T = "thr_T1";
const KEY = `thread:${T}`;

let client: MythraClient | undefined;

const textOf = (s: ClientState, itemId: string) =>
  (s.entities.item.get(itemId) as { text?: string } | undefined)?.text;
afterEach(() => client?.close());

describe("tolerance", () => {
  it("maps unknown enum values and variants to 'unknown' and keeps applying deltas", async () => {
    const engine = new FakeEngine();
    engine.world.set("thread", T, { ...makeThread({ id: T }), activity: "pondering", extra: 1 });
    engine.world.set("item", "itm_1", {
      ...makeItem({ id: "itm_1", threadId: T, seq: 1 }),
      type: "hologram",
      beam: true,
    });
    engine.world.set("item", "itm_2", makeItem({ id: "itm_2", threadId: T, seq: 2, text: "hi" }));
    const c = connectToFake(engine).client;
    client = c;
    c.subscribe("thread", { threadId: T });

    const s = await waitFor(c, (s) => s.topics.get(KEY)?.phase === "live");
    expect(s.entities.thread.get(T)).toMatchObject({ activity: "unknown", title: "A thread" });
    expect(selectThreadItems(s, T).items.map((i) => [i.id, i.type])).toEqual([
      ["itm_1", "unknown"],
      ["itm_2", "assistant"],
    ]);

    const thread = { ...makeThread({ id: T }), activity: "pondering", rev: 2 };
    const upsert = { op: "upsert", ref: { type: "thread", id: T }, value: thread };
    engine.sendOps(KEY, [
      upsert,
      { op: "upsert", ref: { type: "widget", id: "wdg_1" }, value: {} },
      { op: "sparkle" },
    ]);
    engine.sendOps(KEY, [upsert, { op: "text", itemId: "itm_2", field: "text", append: "!" }]);
    await waitFor(c, (s) => textOf(s, "itm_2") === "hi!");
    expect(c.store.getSnapshot().entities.thread.get(T)).toMatchObject({
      rev: 2,
      activity: "unknown",
    });
    expect(c.store.getSnapshot().topics.get(KEY)?.phase).toBe("live");
  });

  it("logs each unknown value once", async () => {
    const engine = new FakeEngine();
    engine.put("thread", makeThread({ id: T }));
    const { client: c, warnings } = connectToFake(engine);
    client = c;
    c.subscribe("thread", { threadId: T });
    await waitFor(c, (s) => s.topics.get(KEY)?.phase === "live");
    const thread = { ...makeThread({ id: T }), activity: "pondering" };
    for (let i = 0; i < 3; i++) {
      engine.sendOps(KEY, [{ op: "upsert", ref: { type: "thread", id: T }, value: thread }]);
    }
    engine.sendOps(KEY, [{ op: "upsert", ref: { type: "widget", id: "w" }, value: {} }]);
    engine.sendOps(KEY, [{ op: "upsert", ref: { type: "widget", id: "w" }, value: {} }]);
    await settle();
    expect(warnings.filter((w) => w.includes("pondering"))).toHaveLength(1);
    expect(warnings.filter((w) => w.includes("widget"))).toHaveLength(1);
    expect(c.store.getSnapshot().entities.thread.get(T)?.activity).toBe("unknown");
  });
});
