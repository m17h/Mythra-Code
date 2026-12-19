// Typed store errors. They cross the worker boundary as plain objects (`toWireError`) and are rebuilt
// on the main thread (`fromWireError`), so `instanceof` works for callers.
//
// Worker-side code imports this file, so it may import only Node built-ins and relative files.

/**
 * The disk is full, read-only or failing. The engine closes the dispatch gate when it sees this
 * (lifecycle.md I-E7, protocol `DISK_FULL`). It's not latched: a later write that succeeds means the
 * storage is back.
 */
export class StorageUnavailable extends Error {
  override readonly name = "StorageUnavailable";
  readonly reason: "full" | "io" | "readOnly" | "workerExited";
  constructor(reason: StorageUnavailable["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

/** The database was written by a newer engine. We never migrate down (lifecycle.md I-E8). */
export class SchemaTooNew extends Error {
  override readonly name = "SchemaTooNew";
  readonly dbVersion: number;
  readonly codeVersion: number;
  constructor(dbVersion: number, codeVersion: number) {
    super(
      `database schema v${dbVersion} is newer than this engine's v${codeVersion}; update Mythra Code`,
    );
    this.dbVersion = dbVersion;
    this.codeVersion = codeVersion;
  }
}

/** A migration failed; its transaction was rolled back and the backup is untouched. */
export class MigrationFailed extends Error {
  override readonly name = "MigrationFailed";
  readonly version: number;
  constructor(version: number, message: string) {
    super(`migration ${version} failed: ${message}`);
    this.version = version;
  }
}

/** Same `(principal, cmd.id)` with a different payload hash (protocol `COMMAND_ID_REUSED`). */
export class CommandIdReused extends Error {
  override readonly name = "CommandIdReused";
  readonly commandId: string;
  constructor(commandId: string) {
    super(`command id ${commandId} was already used with a different payload`);
    this.commandId = commandId;
  }
}

/**
 * A write's `expectChanges` didn't match, so the whole transaction rolled back. This is how
 * compare-and-set works (expected revisions, claiming a request once).
 */
export class GuardFailed extends Error {
  override readonly name = "GuardFailed";
  readonly writeIndex: number;
  readonly expected: number;
  readonly actual: number;
  constructor(writeIndex: number, expected: number, actual: number) {
    super(`write ${writeIndex} changed ${actual} row(s), expected ${expected}`);
    this.writeIndex = writeIndex;
    this.expected = expected;
    this.actual = actual;
  }
}

/** The store was closed, or a cursor is unknown (closed, finished or idle-expired). */
export class StoreClosed extends Error {
  override readonly name = "StoreClosed";
}

export type StoreError =
  StorageUnavailable | SchemaTooNew | MigrationFailed | CommandIdReused | GuardFailed | StoreClosed;

// SQLite primary result codes (https://sqlite.org/rescode.html). node:sqlite reports extended codes
// in `errcode`; the low byte is the primary code.
const SQLITE_READONLY = 8;
const SQLITE_IOERR = 10;
const SQLITE_FULL = 13;
const SQLITE_CANTOPEN = 14;

/** Maps a node:sqlite error to `StorageUnavailable` when it's about the disk; otherwise returns it. */
export function classifySqliteError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const code = (err as { errcode?: unknown }).errcode;
  if (typeof code !== "number") return err;
  switch (code & 0xff) {
    case SQLITE_FULL:
      return new StorageUnavailable("full", `database or disk is full: ${err.message}`);
    case SQLITE_IOERR:
    case SQLITE_CANTOPEN:
      return new StorageUnavailable("io", `disk I/O error: ${err.message}`);
    case SQLITE_READONLY:
      return new StorageUnavailable("readOnly", `database is read-only: ${err.message}`);
    default:
      return err;
  }
}

/** Maps a Node fs error (blob files, backups) to `StorageUnavailable` when it's about the disk. */
export function classifyFsError(err: unknown): unknown {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") {
    return new StorageUnavailable("full", `disk is full: ${(err as Error).message}`);
  }
  if (code === "EIO")
    return new StorageUnavailable("io", `disk I/O error: ${(err as Error).message}`);
  if (code === "EROFS") {
    return new StorageUnavailable(
      "readOnly",
      `file system is read-only: ${(err as Error).message}`,
    );
  }
  return err;
}

export interface WireError {
  name: string;
  message: string;
  fields: Record<string, unknown>;
}

export function toWireError(err: unknown): WireError {
  if (!(err instanceof Error)) return { name: "Error", message: String(err), fields: {} };
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(err)) {
    if (v === null || ["string", "number", "boolean"].includes(typeof v)) fields[k] = v;
  }
  return { name: err.name, message: err.message, fields };
}

export function fromWireError(w: WireError): Error {
  const f = w.fields;
  const num = (k: string) => Number(f[k]);
  switch (w.name) {
    case "StorageUnavailable": {
      const e = new StorageUnavailable(f.reason as StorageUnavailable["reason"], w.message);
      return e;
    }
    case "SchemaTooNew":
      return new SchemaTooNew(num("dbVersion"), num("codeVersion"));
    case "MigrationFailed": {
      const e = new MigrationFailed(num("version"), "");
      e.message = w.message;
      return e;
    }
    case "CommandIdReused":
      return new CommandIdReused(String(f.commandId));
    case "GuardFailed":
      return new GuardFailed(num("writeIndex"), num("expected"), num("actual"));
    case "StoreClosed":
      return new StoreClosed(w.message);
    default: {
      const e = new Error(w.message);
      e.name = w.name;
      Object.assign(e, f);
      return e;
    }
  }
}
