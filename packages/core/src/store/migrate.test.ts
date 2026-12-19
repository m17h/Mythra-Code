import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { MigrationFailed, SchemaTooNew } from "./errors.ts";
import { listBackups, type Migration, migrate, schemaVersion } from "./migrate.ts";
import { MIGRATIONS } from "./schema/index.ts";
import { openStore } from "./store.ts";
import { tempDir } from "./testing/seed.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
function dir() {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
}

const extra = (version: number): Migration => ({
  version,
  name: `t${version}`,
  sql: `CREATE TABLE t${version} (x INTEGER) STRICT; INSERT INTO t${version} VALUES (${version});`,
});

describe("migrations", () => {
  it("creates schema v1 on a new database without a pointless backup", async () => {
    const dataDir = dir();
    const store = await openStore({ dataDir });
    expect(store.migration).toEqual({ from: 0, to: 1, backupPath: null });
    const tables = await store.all<{ name: string }>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
    );
    const names = tables.map((t) => t.name);
    for (const t of ["threads", "turns", "items", "requests", "delegated_tasks", "parent_wakes"]) {
      expect(names).toContain(t);
    }
    expect(await store.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
    await store.close();

    // Reopening at the same version neither migrates nor backs up.
    const again = await openStore({ dataDir });
    expect(again.migration).toEqual({ from: 1, to: 1, backupPath: null });
    await again.close();
  });

  it("backs up before each upgrade, keeps only the newest 3, and each backup is the old schema", () => {
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const backupDir = `${dataDir}/backups`;
    let clock = Date.parse("2026-12-19T10:00:00.000Z");
    const opts = {
      dbPath,
      backupDir,
      keepBackups: 3,
      now: () => {
        clock += 1000;
        return new Date(clock);
      },
    };

    const all = [...MIGRATIONS, extra(2), extra(3), extra(4), extra(5)];
    for (let n = 1; n <= all.length; n++) {
      const db = new DatabaseSync(dbPath);
      const report = migrate(db, all.slice(0, n), opts);
      expect(report.to).toBe(n);
      expect(report.backupPath === null).toBe(n === 1);
      db.close();
    }

    const backups = listBackups(backupDir, dbPath);
    expect(backups).toHaveLength(3); // v1→2's copy was rotated out
    expect(backups.map((b) => /\.(v\d+)\.bak$/.exec(b)?.[1])).toEqual(["v2", "v3", "v4"]);
    backups.forEach((b, i) => {
      const copy = new DatabaseSync(b, { readOnly: true });
      expect(schemaVersion(copy)).toBe(i + 2);
      copy.close();
    });
  });

  it("refuses a database whose schema is newer than the code, and leaves it alone", async () => {
    const dataDir = dir();
    const store = await openStore({ dataDir, migrations: [...MIGRATIONS, extra(2)] });
    await store.close();

    const err = await openStore({ dataDir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SchemaTooNew);
    expect(err).toMatchObject({ dbVersion: 2, codeVersion: 1 });

    const db = new DatabaseSync(`${dataDir}/mythra.db`, { readOnly: true });
    expect(schemaVersion(db)).toBe(2);
    db.close();
    expect(listBackups(`${dataDir}/backups`, `${dataDir}/mythra.db`)).toHaveLength(0);
  });

  it("rolls a failed migration back completely and keeps the backup", () => {
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const opts = { dbPath, backupDir: `${dataDir}/backups`, keepBackups: 3 };
    const db = new DatabaseSync(dbPath);
    migrate(db, MIGRATIONS, opts);
    const broken: Migration = {
      version: 2,
      name: "broken",
      sql: "CREATE TABLE half (x INTEGER); INSERT INTO nowhere VALUES (1);",
    };
    expect(() => migrate(db, [...MIGRATIONS, broken], opts)).toThrow(MigrationFailed);
    expect(schemaVersion(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'half'").get()).toBeUndefined();
    db.close();
    expect(listBackups(opts.backupDir, dbPath)).toHaveLength(1);
  });
});
