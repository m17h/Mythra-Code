import { afterEach, expect, it } from "vitest";
import { openStore, type Store } from "../store/store.ts";
import { newStore } from "../store/testing/new-store.ts";
import { tempDir } from "../store/testing/seed.ts";
import type { EngineCore } from "./core.ts";
import { collectLogGarbage, LOG_GC } from "./log-gc.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

// Both tables grew for good: eight busy agents add over 100 MB an hour to the change log.
it("removes old change records and receipts in batches, and the sequence never goes back", async () => {
  const t = tempDir();
  cleanups.push(t.cleanup);
  await newStore(t.dir);
  const store: Store = await openStore({ dataDir: t.dir });
  cleanups.push(() => store.close());
  const now = Date.parse("2026-12-23T12:00:00.000Z");
  const add = (id: string, agoMs: number, n: number) =>
    store.transact({
      command: { principal: "local:p", id, method: "m", args: {} },
      changes: Array.from({ length: n }, (_, i) => ({
        op: "text" as const,
        itemId: `itm_${id}${i}`,
        field: "text" as const,
        append: "x",
      })),
      at: new Date(now - agoMs).toISOString(),
    });
  await add("ancient", LOG_GC.receiptsMs + 1, 5);
  await add("yesterday", LOG_GC.changesMs + 1, 4);
  await add("recent", LOG_GC.changesMs - 1, 3);
  const core = { store, state: "ready", ports: { clock: { now: () => now } } };
  const pass = () => collectLogGarbage(core as unknown as EngineCore, { ...LOG_GC, batch: 2 });

  await pass();
  const left = await store.all<{ id: string }>("SELECT command_id AS id FROM changes");
  expect(left.map((r) => r.id)).toEqual(["recent", "recent", "recent"]);
  const receipts = await store.all<{ id: string }>(
    "SELECT command_id AS id FROM command_receipts ORDER BY id",
  );
  expect(receipts.map((r) => r.id)).toEqual(["recent", "yesterday"]);

  // A quiet day: the log empties, and the next change still gets the next position.
  await store.transact({ writes: [{ sql: "DELETE FROM changes" }] });
  const next = await add("next", 0, 1);
  expect(next.watermark).toBe(store.watermarkAt(13));
});
