// A private copy of 1.x's database, made with SQLite's backup API (PLAN.md §4). 1.x may still be
// installed and running, and its data is never written, moved or locked: the copy is taken under
// an ordinary read transaction, and everything the importer reads comes from the copy.
import { existsSync, rmSync, statSync } from "node:fs";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export type V1SourceProblem = "missing" | "locked" | "corrupt" | "notV1" | "unreadable";

/** The 1.x database couldn't be copied or isn't one; `problem` says which, `message` in words. */
export class V1SourceError extends Error {
  readonly problem: V1SourceProblem;
  constructor(problem: V1SourceProblem, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "V1SourceError";
    this.problem = problem;
  }
}

const MESSAGES: Record<V1SourceProblem, string> = {
  missing: "Mythra Code 1.x's database isn't there any more.",
  locked: "Mythra Code 1.x's database is locked by another program. Try again in a moment.",
  corrupt: "Mythra Code 1.x's database is damaged, so it can't be read.",
  notV1: "That file isn't a Mythra Code 1.x database.",
  unreadable: "Mythra Code 1.x's database couldn't be read.",
};

/** SQLite's primary result code: BUSY and LOCKED mean someone holds a lock; CORRUPT and NOTADB, damage. */
function classify(err: unknown): V1SourceError {
  if (err instanceof V1SourceError) return err;
  const code = Number((err as { errcode?: unknown })?.errcode) & 0xff;
  const problem: V1SourceProblem =
    code === 5 || code === 6 ? "locked" : code === 11 || code === 26 ? "corrupt" : "unreadable";
  return new V1SourceError(problem, MESSAGES[problem], { cause: err });
}

interface Stamp {
  size: number;
  mtimeMs: number;
}
const stampOf = (path: string): Stamp => {
  const s = statSync(path);
  return { size: s.size, mtimeMs: s.mtimeMs };
};

/**
 * The source, read-only. With no `-wal` beside it nothing has it open, and it's opened immutable:
 * no lock and no `-wal`/`-shm` files made next to 1.x's data. With a `-wal` (1.x running, or
 * stopped without a checkpoint) it's read like any live WAL database, so the copy includes what's
 * only in the WAL; the database and the WAL stay byte for byte as they were.
 */
function openSource(dbPath: string, live: boolean, busyTimeoutMs: number): DatabaseSync {
  // quirk: PLATFORM-034
  if (live) return new DatabaseSync(dbPath, { readOnly: true, timeout: busyTimeoutMs });
  const url = pathToFileURL(dbPath);
  url.search = "?immutable=1";
  return new DatabaseSync(url, { readOnly: true });
}

/** SQLite's "copy every page in one step", as a positive int32 every supported Node accepts. */
const ALL_PAGES = 2_147_483_647;

async function copyOnce(dbPath: string, copyPath: string, live: boolean, busyTimeoutMs: number) {
  rmSync(copyPath, { force: true });
  const source = openSource(dbPath, live, busyTimeoutMs);
  try {
    // The read transaction starts with a query, whose error carries SQLite's code (locked,
    // damaged); a failed backup step reaches us without one.
    // quirk: PLATFORM-035
    source.exec("BEGIN");
    source.prepare("SELECT count(*) AS n FROM sqlite_master").get();
    // One step: every page under that read transaction, so the copy is consistent even while 1.x
    // writes. The page count is the largest int32, not SQLite's `-1`, which Node 24 refuses.
    // quirk: PLATFORM-036
    await backup(source, copyPath, { rate: ALL_PAGES });
  } finally {
    source.close();
  }
}

/**
 * The copy is ours: rollback journal (no sidecar files), a structural check, and 1.x's
 * `app_state` table, or it isn't 1.x's database.
 */
function verifyCopy(copyPath: string): void {
  const db = new DatabaseSync(copyPath);
  try {
    db.exec("PRAGMA journal_mode = DELETE");
    const check = db.prepare("PRAGMA quick_check").all();
    if (check.length !== 1 || Object.values(check[0] ?? {})[0] !== "ok") {
      throw new V1SourceError("corrupt", MESSAGES.corrupt);
    }
    const table = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'app_state'")
      .get();
    if (!table) throw new V1SourceError("notV1", MESSAGES.notV1);
  } finally {
    db.close();
  }
}

export interface SnapshotOptions {
  /** How long to wait for a lock 1.x holds before giving up (default 5 s). */
  busyTimeoutMs?: number;
}

/**
 * Copies 1.x's database at `dbPath` to `copyPath` (which it replaces). Throws `V1SourceError`
 * when the source is missing, locked, damaged or not 1.x's; the copy is removed then.
 */
export async function snapshotV1(
  dbPath: string,
  copyPath: string,
  o: SnapshotOptions = {},
): Promise<{ bytes: number }> {
  if (!existsSync(dbPath)) throw new V1SourceError("missing", MESSAGES.missing);
  const busy = o.busyTimeoutMs ?? 5_000;
  try {
    const before = stampOf(dbPath);
    const live = existsSync(`${dbPath}-wal`);
    await copyOnce(dbPath, copyPath, live, busy);
    // 1.x started while the immutable copy ran: copy again the way a live database is read.
    const after = stampOf(dbPath);
    const changed = after.size !== before.size || after.mtimeMs !== before.mtimeMs;
    if (!live && (changed || existsSync(`${dbPath}-wal`))) {
      await copyOnce(dbPath, copyPath, true, busy);
    }
    verifyCopy(copyPath);
    return { bytes: before.size };
  } catch (err) {
    removeCopy(copyPath);
    throw classify(err);
  }
}

/** The copy and any journal SQLite left beside it. */
export function removeCopy(copyPath: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    rmSync(`${copyPath}${suffix}`, { force: true });
  }
}
