// The publish bus's bounded queues: a subscriber that stops draining gets a fresh snapshot instead
// of an ever-growing backlog, and never a change twice or a gap.
import type { TopicRef } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { PublishBus, type PublishedRoute } from "./publish.ts";

const change = (seq: number): PublishedRoute => ({
  seq,
  watermark: `i.${seq}`,
  op: { op: "remove", ref: { type: "deskEntry", id: `entry-${"x".repeat(40)}-${seq}` } },
  routes: ["desk"],
});

describe("publish bus", () => {
  it("replaces an overflowing queue with a resnapshot, then continues after its watermark", async () => {
    let committed = 0;
    const bus = new PublishBus(
      async () => ({
        snapshot: { upTo: committed },
        seq: committed,
        watermark: `i.${committed}`,
        interest: ["desk"],
      }),
      { maxPendingBytes: 400 },
    );
    const slow = await bus.subscribe({ topic: "desk" } as TopicRef, { wake: () => {} });
    const other = await bus.subscribe({ topic: "projects" } as TopicRef, { wake: () => {} });
    for (let i = 1; i <= 12; i++) bus.publish([change(++committed)]);
    await new Promise((r) => setTimeout(r, 0));
    bus.publish([change(++committed)]);

    const items = slow.subscription.take();
    expect(items[0]).toMatchObject({
      kind: "resnapshot",
      reason: "overflow",
      snapshot: { upTo: 12 },
    });
    expect(items.slice(1)).toEqual([{ kind: "delta", watermark: "i.13", ops: [change(13).op] }]);
    expect(other.subscription.take()).toEqual([]); // filtered by topic
  });
});
