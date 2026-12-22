import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { listBackups } from "./migrate.ts";
import { MIGRATIONS } from "./schema/index.ts";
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

describe("crash mid-backup", () => {
  it("never passes the cut copy off as a backup; the next one is whole and removes it", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const old = await openStore({ dataDir: t.dir, migrations: MIGRATIONS.slice(0, -1) });
    await old.transact({ writes: seedThreadWrites().writes });
    await old.close();
    const backups = join(t.dir, "backups");

    const child = spawnSync(process.execPath, [CHILD, old.dbPath, backups], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
    });
    expect(child.stdout).toBe("killing mid-backup\n");
    expect(readdirSync(backups)).not.toEqual([]);
    expect(listBackups(backups, old.dbPath)).toEqual([]);

    const store = await openStore({ dataDir: t.dir });
    cleanups.push(() => store.close());
    const { backupPath } = store.migration;
    expect(readdirSync(backups).map((n) => join(backups, n))).toEqual([backupPath]);
    const copy = new DatabaseSync(String(backupPath), { readOnly: true });
    expect(copy.prepare("SELECT id FROM threads").all()).toEqual([{ id: "thr_1" }]);
    copy.close();
  });
});
