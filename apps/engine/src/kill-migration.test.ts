// M1.9 (PC): the engine killed in the middle of a migration, on the start after an update. The home
// holds a real conversation whose last turn an earlier engine died in. The updated engine has two
// migrations more (testing/next-db-worker.ts). It's killed with the second one's transaction open,
// and the next one finishes: nothing is lost, and what recovery needed to know is still known
// (lifecycle.md I-E8, §10.4). Needs a current mythra-spawn build.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { registerPacking } from "@mythra/core/testing";
import { turn } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { findSpawnHelper } from "./testing/engine-process.ts";
import { KillFixture, newRepo } from "./testing/kill-fixture.ts";

const SCRIPT = {
  codex: { turns: [turn().text("the first answer").end(), turn().approval("a1", "Run it").end()] },
};

const helper = findSpawnHelper();
let f: KillFixture;
afterAll(() => f?.close());

function withDb<T>(file: string, fn: (db: DatabaseSync) => T, readOnly = false): T {
  const db = new DatabaseSync(file, { readOnly });
  registerPacking(db);
  try {
    // The engine may have the file to itself for a moment, as it starts.
    db.exec("PRAGMA busy_timeout = 5000");
    return fn(db);
  } finally {
    db.close();
  }
}

const versionOf = (db: DatabaseSync) =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

/** Whether the migration to `version` is in, and the next one has its transaction open. */
function migratingAfter(version: number, db: DatabaseSync): boolean {
  if (versionOf(db) !== version) return false;
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN IMMEDIATE");
    db.exec("ROLLBACK");
    return false;
  } catch {
    return true;
  }
}

describe.skipIf("skip" in helper)("the engine killed in the middle of a migration", () => {
  it("the next one finishes it: the conversation is there, and its cut-short turn is recovered", async () => {
    f = new KillFixture((helper as { bin: string }).bin);
    const db = join(f.home, "mythra.db");
    const dir = join(f.root, "project");
    newRepo(dir);
    await f.start(SCRIPT);
    const where = { projectId: await f.project(dir), checkout: "projectFolder" } as const;
    const { threadId, turnId } = await f.thread({ ...where, provider: "codex", text: "hello" });
    await f.until("the first answer", () => f.turnRow(turnId)?.status === "completed");
    await f.client.call("turn.send", { threadId, input: { text: "go on" } });
    const request = await f.openRequest(threadId);
    await f.kill();

    const before = withDb(db, versionOf);
    f.env.MYTHRA_FAKE_UPDATE = "slow";
    await f.crashStarting(SCRIPT, "the update's second migration", () =>
      withDb(db, (d) => migratingAfter(before + 1, d)),
    );
    expect(withDb(db, versionOf)).toBe(before + 1);

    f.env.MYTHRA_FAKE_UPDATE = "done";
    await f.start(SCRIPT);
    expect(withDb(db, versionOf, true)).toBe(before + 2);
    const said = f
      .items(threadId)
      .some((i) => i.type === "assistant" && i.text === "the first answer");
    expect(said).toBe(true);
    expect(f.turnRow(turnId)?.status).toBe("completed");
    expect(f.turnRow(request.turnId)).toMatchObject({
      status: "interrupted",
      endReason: "engineLost",
    });
    expect(f.calls(f.engine.pid)).toEqual([]);

    // One whole copy from before each start that migrated something.
    const backups = readdirSync(join(f.home, "backups")).sort();
    expect(backups.map((n) => n.split(".").slice(-2).join("."))).toEqual([
      `v${before}.bak`,
      `v${before + 1}.bak`,
    ]);
    for (const name of backups) {
      withDb(
        join(f.home, "backups", name),
        (d) => {
          expect(d.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
          expect(d.prepare("SELECT id FROM threads").all()).toEqual([{ id: threadId }]);
        },
        true,
      );
    }
  }, 60_000);
});
