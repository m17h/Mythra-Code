import { once } from "node:events";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { CommandIdReused, GuardFailed, StorageUnavailable } from "./errors.ts";
import { parseWatermark } from "./hash.ts";
import { updateRows } from "./sql.ts";
import { openStore, type Store, type StoreOptions } from "./store.ts";
import { itemWrite, seedThreadWrites, tempDir } from "./testing/seed.ts";
import { openWriter } from "./tx.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function freshStore(
  opts: Partial<StoreOptions> = {},
): Promise<{ store: Store; dataDir: string }> {
  const t = tempDir();
  cleanups.push(t.cleanup);
  const store = await openStore({ dataDir: t.dir, ...opts });
  cleanups.push(() => store.close());
  const seed = seedThreadWrites();
  await store.transact({ writes: seed.writes });
  return { store, dataDir: t.dir };
}

const upsertItem = (seq: number) =>
  ({ op: "text", itemId: `itm_1x${seq}`, field: "text", append: `+${seq}` }) as const;

describe("command receipts", () => {
  it("stores the outcome once and answers a retry with it, without re-running the writes", async () => {
    const { store } = await freshStore();
    const command = {
      principal: "local:hst_1",
      id: "c-1",
      method: "thread.send",
      args: { a: 1, b: [1, 2] },
    };
    const first = await store.transact({
      command,
      writes: [itemWrite("thr_1", 1)],
      changes: [upsertItem(1)],
      result: { turnId: "trn_1" },
    });
    expect(first.duplicate).toBe(false);

    // Same id, same payload (keys in another order): the stored outcome, nothing re-applied.
    const again = await store.transact({
      command: { ...command, args: { b: [1, 2], a: 1 } },
      writes: [itemWrite("thr_1", 1)], // would violate UNIQUE if it ran
      changes: [upsertItem(1)],
    });
    expect(again).toMatchObject({
      duplicate: true,
      outcome: "applied",
      result: { turnId: "trn_1" },
      watermark: first.watermark,
      appliedAt: first.appliedAt,
    });
    expect(await store.all("SELECT seq FROM changes")).toHaveLength(1);

    // Another principal may use the same client UUID independently.
    const other = await store.transact({
      command: { ...command, principal: "device:d1" },
      writes: [itemWrite("thr_1", 2)],
    });
    expect(other.duplicate).toBe(false);
  });

  it("rejects a reused id with a different payload and writes nothing", async () => {
    const { store } = await freshStore();
    const command = {
      principal: "local:hst_1",
      id: "c-2",
      method: "thread.send",
      args: { text: "hi" },
    };
    await store.transact({ command, writes: [itemWrite("thr_1", 1)] });
    const before = await store.watermark();

    const reused = store.transact({
      command: { ...command, args: { text: "bye" } },
      writes: [itemWrite("thr_1", 2)],
      changes: [upsertItem(2)],
    });
    await expect(reused).rejects.toBeInstanceOf(CommandIdReused);
    await expect(
      store.transact({ command: { ...command, expectRev: 3 }, writes: [] }),
    ).rejects.toBeInstanceOf(CommandIdReused);
    expect(await store.all("SELECT id FROM items")).toHaveLength(1);
    expect(await store.watermark()).toBe(before);
  });

  it("stores a domain rejection so the retry gets the same refusal", async () => {
    const { store } = await freshStore();
    const command = { principal: "p", id: "c-3", method: "request.answer", args: { x: 1 } };
    const refusal = { code: "REQUEST_ALREADY_CLAIMED", details: { claimedBy: "device:d1" } };
    await store.transact({ command, outcome: "rejected", result: refusal });
    const retry = await store.transact({ command });
    expect(retry).toMatchObject({ duplicate: true, outcome: "rejected", result: refusal });
  });

  it("rolls everything back when a guard fails, and stores no receipt (safe to retry)", async () => {
    const { store } = await freshStore();
    const command = { principal: "p", id: "c-4", method: "thread.rename", args: {} };
    const stale = store.transact({
      command,
      writes: [
        itemWrite("thr_1", 1),
        updateRows("threads", { rev: 1 }, { id: "thr_1", rev: 7 }, 1),
      ],
      changes: [upsertItem(1)],
    });
    await expect(stale).rejects.toBeInstanceOf(GuardFailed);
    expect(await store.all("SELECT id FROM items")).toHaveLength(0);
    expect(await store.all("SELECT * FROM command_receipts")).toHaveLength(0);

    const ok = await store.transact({
      command,
      writes: [updateRows("threads", { rev: 1 }, { id: "thr_1", rev: 0 }, 1)],
    });
    expect(ok.duplicate).toBe(false);
  });
});

describe("watermarks", () => {
  it("orders changes globally across transactions, and keeps growing after a restart", async () => {
    const { store, dataDir } = await freshStore({ instanceId: "inst-a" });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.transact({
          writes: [itemWrite("thr_1", i + 1)],
          changes: [upsertItem(i + 1), upsertItem(i + 1)],
        }),
      ),
    );
    const seqs = results.flatMap((r) => (r.duplicate ? [] : r.changes.map((c) => c.seq)));
    expect(seqs).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    for (const r of results) {
      if (r.duplicate) throw new Error("unexpected duplicate");
      expect(r.watermark).toBe(r.changes.at(-1)?.watermark);
      expect(parseWatermark(r.watermark)?.instanceId).toBe("inst-a");
    }
    // A transaction without changes reports the current position.
    const quiet = await store.transact({ writes: [itemWrite("thr_1", 99)] });
    expect(quiet.watermark).toBe("inst-a.40");
    await store.close();

    const reopened = await openStore({ dataDir, instanceId: "inst-b" });
    cleanups.push(() => reopened.close());
    expect(await reopened.watermark()).toBe("inst-b.40");
    const next = await reopened.transact({ changes: [upsertItem(1)] });
    expect(next.watermark).toBe("inst-b.41");
  });
});

describe("the writer connection", () => {
  it("waits for another program that has the database for a moment, so the engine can start", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const path = join(t.dir, "a.db");
    openWriter(path).close();
    const other = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
       const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(workerData);
       db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE");
       parentPort.postMessage("has it");
       setTimeout(() => db.close(), 100);`,
      { eval: true, workerData: path },
    );
    const gone = once(other, "exit");
    await once(other, "message");
    openWriter(path).close();
    await gone;
  });
});

describe("storage errors", () => {
  it("reports a full database as StorageUnavailable, then recovers when space returns", async () => {
    const states: string[] = [];
    const { store } = await freshStore({ onStorageState: (s) => states.push(s) });
    const pages = (await store.get<{ page_count: number }>("PRAGMA page_count"))?.page_count ?? 0;
    await store.all(`PRAGMA max_page_count = ${pages + 1}`);

    const big = "x".repeat(64 * 1024);
    const full = store.transact({ writes: [itemWrite("thr_1", 1, big)] });
    await expect(full).rejects.toMatchObject({ name: "StorageUnavailable", reason: "full" });
    await expect(full).rejects.toBeInstanceOf(StorageUnavailable);
    expect(states).toEqual(["unavailable"]);
    expect(await store.all("SELECT id FROM items")).toHaveLength(0);

    await store.all("PRAGMA max_page_count = 1073741823");
    await store.transact({ writes: [itemWrite("thr_1", 1, big)] });
    expect(states).toEqual(["unavailable", "ok"]);
  });
});
