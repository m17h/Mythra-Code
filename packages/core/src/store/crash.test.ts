import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openStore } from "./store.ts";
import { itemWrite, seedThreadWrites, tempDir } from "./testing/seed.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const CHILD = fileURLToPath(new URL("./testing/crash-child.ts", import.meta.url));

describe("crash mid-transaction", () => {
  it("leaves no domain row, change or receipt behind, and the command can run again", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const seeded = await openStore({ dataDir: t.dir, instanceId: "i" });
    await seeded.transact({ writes: seedThreadWrites().writes, changes: [] });
    await seeded.transact({ changes: [{ op: "remove", ref: { type: "draft", id: "thr_1" } }] });
    await seeded.close();

    const child = spawnSync(process.execPath, [CHILD, seeded.dbPath], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
    });
    expect(child.stdout).toContain("killing mid-transaction");
    expect(child.stdout).not.toContain("committed");
    expect(child.status === 0).toBe(false);

    const store = await openStore({ dataDir: t.dir, instanceId: "i" });
    cleanups.push(() => store.close());
    expect(await store.all("SELECT id FROM items")).toEqual([]);
    expect(await store.all("SELECT * FROM command_receipts")).toEqual([]);
    expect(await store.watermark()).toBe("i.1");
    expect(await store.get("PRAGMA integrity_check")).toEqual({ integrity_check: "ok" });

    // Nothing half-done blocks the retry: same command id, fresh execution.
    const retry = await store.transact({
      command: { principal: "local:hst_1", id: "c-crash", method: "thread.send", args: {} },
      writes: [1, 2, 3, 4].map((seq) => itemWrite("thr_1", seq)),
      changes: [{ op: "text", itemId: "itm_1x1", field: "text", append: "x" }],
    });
    expect(retry.duplicate).toBe(false);
    expect(retry.watermark).toBe("i.2");
  });
});
