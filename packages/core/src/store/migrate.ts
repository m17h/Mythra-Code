// Migration runner: numbered, forward only, one transaction per migration, a backup of the database
// before the first pending one, and refusal of a database whose schema is newer than the code
// (PLAN.md section 2 "Persistence", lifecycle.md I-E8). The version lives in `PRAGMA user_version`.
//
// Runs inside the DB worker, so it may import only Node built-ins and relative files.
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { classifySqliteError, MigrationFailed, SchemaTooNew } from "./errors.ts";
import { registerPacking } from "./pack.ts";

export interface Migration {
  /** 1, 2, 3… with no gaps. Never renumber or edit a shipped migration; add a new one. */
  version: number;
  name: string;
  sql: string;
}

export interface MigrationReport {
  from: number;
  to: number;
  /** The copy taken before migrating, or null when nothing needed migrating or the DB was new. */
  backupPath: string | null;
}

export interface MigrateOptions {
  dbPath: string;
  backupDir: string;
  keepBackups: number;
  now?: () => Date;
}

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function latestVersion(migrations: readonly Migration[]): number {
  return migrations.length === 0 ? 0 : (migrations[migrations.length - 1]?.version ?? 0);
}

function assertNumbered(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`migrations must be numbered 1..n without gaps; got ${m.version} at ${i}`);
    }
  });
}

function hasUserTables(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
    .get() as { n: number };
  return row.n > 0;
}

export function migrate(
  db: DatabaseSync,
  migrations: readonly Migration[],
  opts: MigrateOptions,
): MigrationReport {
  assertNumbered(migrations);
  registerPacking(db);
  const from = schemaVersion(db);
  const latest = latestVersion(migrations);
  if (from > latest) throw new SchemaTooNew(from, latest);
  if (from === latest) return { from, to: from, backupPath: null };

  // A brand-new file has nothing worth keeping; anything else is copied before we touch it.
  const backupPath =
    from > 0 || hasUserTables(db)
      ? backupDatabase(db, { ...opts, label: `v${from}` }, opts.now?.() ?? new Date())
      : null;

  for (const m of migrations) {
    if (m.version <= from) continue;
    try {
      db.exec("BEGIN IMMEDIATE");
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      if (hasMigrationsTable(db)) {
        db.prepare(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        ).run(m.version, m.name, (opts.now?.() ?? new Date()).toISOString());
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      const classified = classifySqliteError(err);
      if (classified !== err) throw classified;
      throw new MigrationFailed(m.version, err instanceof Error ? err.message : String(err));
    }
  }
  return { from, to: latest, backupPath };
}

function hasMigrationsTable(db: DatabaseSync): boolean {
  return (
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'")
      .get() !== undefined
  );
}

export const BACKUP_SUFFIX = ".bak";
/** Added once it's gzipped (pack-backups.ts). */
export const PACKED_SUFFIX = ".gz";
/** Added to a copy's name until it's whole. */
export const PARTIAL_SUFFIX = ".partial";

function stamp(d: Date): string {
  // 2026-12-19T10:15:00.123Z → 20261219T101500123Z: sorts by time and is a valid file name everywhere.
  return d.toISOString().replace(/[-:.]/g, "");
}

/**
 * Copies the live database with `VACUUM INTO` (consistent, includes the WAL) to
 * `<backupDir>/<db name>.<stamp>.<label>.bak`, then deletes all but the newest `keepBackups`. The
 * copy gets that name once it's whole, so one the engine died in never counts as a backup; the next
 * backup removes it.
 */
export function backupDatabase(
  db: DatabaseSync,
  opts: { dbPath: string; backupDir: string; keepBackups: number; label: string },
  now: Date,
): string {
  mkdirSync(opts.backupDir, { recursive: true });
  const prefix = `${basename(opts.dbPath)}.`;
  removePartials(opts.backupDir, prefix);
  const existing = new Set(readdirSync(opts.backupDir));
  let name = `${prefix}${stamp(now)}.${opts.label}${BACKUP_SUFFIX}`;
  for (let n = 2; existing.has(name); n++) {
    name = `${prefix}${stamp(now)}-${n}.${opts.label}${BACKUP_SUFFIX}`;
  }
  const path = join(opts.backupDir, name);
  const partial = `${path}${PARTIAL_SUFFIX}`;
  try {
    db.prepare("VACUUM INTO ?").run(partial);
    renameWhole(partial, path);
  } catch (err) {
    removePartials(opts.backupDir, prefix);
    throw classifySqliteError(err);
  }
  pruneBackups(opts.backupDir, prefix, opts.keepBackups);
  return path;
}

// quirk: PLATFORM-029
// Whatever looks at new files (an indexer, a virus scanner) can hold the copy for a moment.
function renameWhole(partial: string, path: string): void {
  for (const until = Date.now() + 10_000; ; ) {
    try {
      renameSync(partial, path);
      return;
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      const held = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (!held || Date.now() > until) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/** Copies that were cut short, and their journals. One that can't be removed now is next time. */
function removePartials(backupDir: string, prefix: string): void {
  for (const n of readdirSync(backupDir)) {
    if (!n.startsWith(prefix) || !n.includes(`${BACKUP_SUFFIX}${PARTIAL_SUFFIX}`)) continue;
    try {
      rmSync(join(backupDir, n), { force: true });
    } catch {
      // Something still has it open.
    }
  }
}

const isBackup = (name: string, prefix: string) =>
  name.startsWith(prefix) &&
  (name.endsWith(BACKUP_SUFFIX) || name.endsWith(BACKUP_SUFFIX + PACKED_SUFFIX));

export function listBackups(backupDir: string, dbPath: string): string[] {
  const prefix = `${basename(dbPath)}.`;
  let names: string[];
  try {
    names = readdirSync(backupDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => isBackup(n, prefix))
    .sort()
    .map((n) => join(backupDir, n));
}

function pruneBackups(backupDir: string, prefix: string, keep: number): void {
  const all = readdirSync(backupDir)
    .filter((n) => isBackup(n, prefix))
    .sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    rmSync(join(backupDir, old), { force: true });
  }
}
