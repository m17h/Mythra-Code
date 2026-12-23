import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { MigrationFailed, SchemaTooNew } from "./errors.ts";
import { listBackups, type Migration, migrate, pruneBackups, schemaVersion } from "./migrate.ts";
import { packBackups } from "./pack-backups.ts";
import { MIGRATIONS } from "./schema/index.ts";
import { openStore } from "./store.ts";
import { seedThreadWrites, tempDir } from "./testing/seed.ts";
import { openWriter, runWrite } from "./tx.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
function dir() {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
}

/** The schema version this build creates. */
const N = MIGRATIONS.length;

const extra = (version: number): Migration => ({
  version,
  name: `t${version}`,
  sql: `CREATE TABLE t${version} (x INTEGER) STRICT; INSERT INTO t${version} VALUES (${version});`,
});

describe("migrations", () => {
  it("creates the current schema on a new database without a pointless backup", async () => {
    const dataDir = dir();
    const store = await openStore({ dataDir });
    expect(store.migration).toEqual({ from: 0, to: N, backupPath: null });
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
    expect(again.migration).toEqual({ from: N, to: N, backupPath: null });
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

    // Upgrade one version at a time from v1 to N + 4.
    const all = [...MIGRATIONS, extra(N + 1), extra(N + 2), extra(N + 3), extra(N + 4)];
    for (let n = 1; n <= all.length; n++) {
      const db = new DatabaseSync(dbPath);
      const report = migrate(db, all.slice(0, n), opts);
      expect(report.to).toBe(n);
      expect(report.backupPath === null).toBe(n === 1);
      db.close();
    }

    const backups = listBackups(backupDir, dbPath);
    const last = all.length;
    expect(backups).toHaveLength(3); // older copies were rotated out
    expect(backups.map((b) => /\.(v\d+)\.bak$/.exec(b)?.[1])).toEqual(
      [last - 3, last - 2, last - 1].map((v) => `v${v}`),
    );
    backups.forEach((b, i) => {
      const copy = new DatabaseSync(b, { readOnly: true });
      expect(schemaVersion(copy)).toBe(last - 3 + i);
      copy.close();
    });
  });

  it("gzips the copies whole, still counts them as backups, and leaves them when stopped", async () => {
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const backupDir = `${dataDir}/backups`;
    const opts = { dbPath, backupDir, keepBackups: 1 };
    const db = new DatabaseSync(dbPath);
    migrate(db, MIGRATIONS, opts);
    migrate(db, [...MIGRATIONS, extra(N + 1)], opts);
    const [copy] = listBackups(backupDir, dbPath) as [string];
    const whole = readFileSync(copy);

    await packBackups(backupDir, () => true);
    expect(readdirSync(backupDir)).toEqual([basename(copy)]);

    await packBackups(backupDir, () => false);
    expect(listBackups(backupDir, dbPath)).toEqual([`${copy}.gz`]);
    expect(gunzipSync(readFileSync(`${copy}.gz`)).equals(whole)).toBe(true);
    // The next migration's copy takes its place.
    migrate(db, [...MIGRATIONS, extra(N + 1), extra(N + 2)], opts);
    db.close();
    expect(listBackups(backupDir, dbPath)).toHaveLength(1);
    expect(listBackups(backupDir, dbPath)[0]).toMatch(/\.bak$/);
  });

  it("deletes backups over 30 days old by the time in their name, never the newest or another file", () => {
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const backupDir = `${dataDir}/backups`;
    mkdirSync(backupDir);
    const others = [
      "mythra.db.20260101T000000000Z.v1.bak.partial",
      "mythra.db.20260101T000000000Z.v1.bak.gz.partial",
      "mythra.db.mine.bak",
      "mythra.db.other.20260101T000000000Z.v1.bak",
      "other.db.20260101T000000000Z.v1.bak",
      "notes.txt",
    ];
    const put = (...names: string[]) => {
      for (const n of names) writeFileSync(`${backupDir}/${n}`, "");
    };
    const left = () => readdirSync(backupDir).filter((n) => !others.includes(n));
    put(...others);
    put(
      "mythra.db.20261101T100000000Z.v1.bak",
      "mythra.db.20261102T100000000Z.v2.bak.gz",
      "mythra.db.20261110T100000000Z.v3.bak.gz",
      "mythra.db.20261111T100000000Z.v4.bak",
    );
    // To the millisecond: v3 is 30 days old, not older. Every file was written just now.
    pruneBackups(backupDir, dbPath, new Date("2026-12-10T10:00:00.000Z"));
    expect(left()).toEqual([
      "mythra.db.20261110T100000000Z.v3.bak.gz",
      "mythra.db.20261111T100000000Z.v4.bak",
    ]);

    pruneBackups(backupDir, dbPath, new Date("2027-12-10T10:00:00.000Z"));
    expect(left()).toEqual(["mythra.db.20261111T100000000Z.v4.bak"]);
    expect(readdirSync(backupDir)).toEqual(expect.arrayContaining(others));
  });

  it("opens a v9 database the 1.x import ran on: its key, index and tables go, its rows stay", async () => {
    // The installed Alpha 1 beta is at v9 (decisions/0011): v9 stays in the list and v10 tidies up.
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const opts = { dbPath, backupDir: `${dataDir}/backups`, keepBackups: 3 };
    const db = openWriter(dbPath);
    migrate(db, MIGRATIONS.slice(0, 9), opts);
    for (const w of seedThreadWrites().writes) runWrite(db, w.sql, w.params);
    db.exec(`UPDATE projects SET doc = '{"name":"garden","importedFrom":"v1:p-1"}'`);
    db.exec(`UPDATE threads SET doc = '{"title":"from 1.x","importedFrom":"v1:t-1"}'`);
    db.exec(`INSERT INTO imports (id, source, source_path, state, started_at)
             VALUES ('imp_1', 'v1', 'C:/old', 'done', '2026-12-20T10:00:00.000Z')`);
    db.exec(`INSERT INTO import_map (source_kind, source_key, import_id, entity_type, entity_id)
             VALUES ('thread', 't-1', 'imp_1', 'thread', 'thr_1')`);
    db.close();

    const store = await openStore({ dataDir });
    expect(store.migration).toMatchObject({ from: 9, to: N });
    expect(store.migration.backupPath).toMatch(/\.v9\.bak$/);
    const left = await store.all(
      "SELECT name FROM sqlite_schema WHERE name IN ('imports', 'import_map', 'threads_imported_from')",
    );
    expect(left).toEqual([]);
    expect(await store.all("SELECT doc FROM projects")).toEqual([{ doc: '{"name":"garden"}' }]);
    expect(await store.all("SELECT id, doc FROM threads")).toEqual([
      { id: "thr_1", doc: '{"title":"from 1.x"}' },
    ]);
    await store.close();
  });

  it("refuses a database whose schema is newer than the code, and leaves it alone", async () => {
    const dataDir = dir();
    const store = await openStore({ dataDir, migrations: [...MIGRATIONS, extra(N + 1)] });
    await store.close();

    const err = await openStore({ dataDir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SchemaTooNew);
    expect(err).toMatchObject({ dbVersion: N + 1, codeVersion: N });

    const db = new DatabaseSync(`${dataDir}/mythra.db`, { readOnly: true });
    expect(schemaVersion(db)).toBe(N + 1);
    db.close();
    expect(listBackups(`${dataDir}/backups`, `${dataDir}/mythra.db`)).toHaveLength(0);
  });

  it("rolls a failed migration back completely and keeps the backup", () => {
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const opts = { dbPath, backupDir: `${dataDir}/backups`, keepBackups: 3 };
    const db = new DatabaseSync(dbPath);
    migrate(db, MIGRATIONS, opts);
    const latest = MIGRATIONS.length;
    const broken: Migration = {
      version: latest + 1,
      name: "broken",
      sql: "CREATE TABLE half (x INTEGER); INSERT INTO nowhere VALUES (1);",
    };
    expect(() => migrate(db, [...MIGRATIONS, broken], opts)).toThrow(MigrationFailed);
    expect(schemaVersion(db)).toBe(latest);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'half'").get()).toBeUndefined();
    db.close();
    expect(listBackups(opts.backupDir, dbPath)).toHaveLength(1);
  });
});
