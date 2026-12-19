import { afterEach, describe, expect, it } from "vitest";
import type { Write } from "./messages.ts";
import { openStore } from "./store.ts";
import { itemWrite, seedThreadWrites, tempDir } from "./testing/seed.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const TOTAL = 20_000;

describe("paged reads", () => {
  it("reads a large table page by page from one snapshot while writes commit in between", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const store = await openStore({ dataDir: t.dir, instanceId: "i" });
    cleanups.push(() => store.close());

    const seed = seedThreadWrites();
    const bulk: Write[] = Array.from({ length: TOTAL }, (_, i) => itemWrite("thr_1", i + 1));
    await store.transact({ writes: [...seed.writes, ...bulk], changes: [] });
    const start = await store.watermark();

    const cursor = await store.cursor<{ seq: number }>(
      "SELECT seq FROM items WHERE thread_id = ? ORDER BY seq",
      ["thr_1"],
      1000,
    );
    expect(cursor.watermark).toBe(start);

    const seen: number[] = [];
    const order: string[] = [];
    let writes = 0;
    const pending: Promise<unknown>[] = [];
    for await (const page of cursor) {
      seen.push(...page.map((r) => r.seq));
      order.push("page");
      // A writer keeps going while the read is half done; its commits must not wait for the read.
      if (writes < 5) {
        const seq = TOTAL + ++writes;
        pending.push(
          store
            .transact({
              writes: [itemWrite("thr_1", seq)],
              changes: [{ op: "text", itemId: `itm_1x${seq}`, field: "text", append: "x" }],
            })
            .then(() => order.push("write")),
        );
      }
    }
    await Promise.all(pending);

    // The snapshot: exactly the rows that existed when the cursor opened, in order.
    expect(seen).toHaveLength(TOTAL);
    expect(seen[0]).toBe(1);
    expect(seen.at(-1)).toBe(TOTAL);
    // Writes committed between pages, not after the whole read.
    expect(order.indexOf("write")).toBeLessThan(order.lastIndexOf("page"));
    expect(await store.get("SELECT count(*) AS n FROM items")).toEqual({ n: TOTAL + 5 });
    expect(await store.watermark()).toBe("i.5");
  });

  it("frees a cursor that is closed early, so the pool isn't exhausted", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const store = await openStore({ dataDir: t.dir, maxCursors: 2 });
    cleanups.push(() => store.close());
    for (let i = 0; i < 5; i++) {
      const c = await store.cursor("SELECT * FROM sqlite_schema", [], 1);
      await c.next();
      await c.close();
    }
    const a = await store.cursor("SELECT 1");
    const b = await store.cursor("SELECT 1");
    await expect(store.cursor("SELECT 1")).rejects.toThrow(/too many open cursors/);
    await a.close();
    await b.close();
  });
});
