// An engine start with nothing to migrate must still delete old backups, or they'd stay until the
// next migration.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Harness, until } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

it("deletes backups over 30 days old on a start that migrates nothing", async () => {
  h = await Harness.start({ turns: [] });
  const backups = join(h.dataDir, "backups");
  mkdirSync(backups, { recursive: true });
  const newest = "mythra.db.20200202T000000000Z.v2.bak.gz";
  writeFileSync(join(backups, "mythra.db.20200101T000000000Z.v1.bak.gz"), "");
  writeFileSync(join(backups, newest), "");
  await h.crashAndRestart();
  expect(h.engine.store.migration.backupPath).toBeNull();
  await until(() => readdirSync(backups).length === 1);
  expect(readdirSync(backups)).toEqual([newest]);
});
