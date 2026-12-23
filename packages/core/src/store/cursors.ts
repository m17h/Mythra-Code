// Paged reads. Each cursor gets its own read-only connection and holds one read transaction from
// open to close, so every page comes from the same WAL snapshot while the writer keeps committing
// between pages. The worker answers one page per message, so a big read never holds up a write for
// longer than one page.
//
// Worker-loadable: Node built-ins and relative files only.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { classifySqliteError, StoreClosed } from "./errors.ts";
import type { SqlParams } from "./messages.ts";
import { registerPacking } from "./pack.ts";

interface Cursor {
  db: DatabaseSync;
  rows: Iterator<unknown>;
  lastUsed: number;
}

export interface CursorOpened {
  cursorId: number;
  /** The change sequence the snapshot reflects. */
  seq: number;
}

export interface CursorPage {
  rows: unknown[];
  done: boolean;
}

export class CursorPool {
  private readonly cursors = new Map<number, Cursor>();
  private readonly idle: DatabaseSync[] = [];
  private nextId = 1;
  private readonly dbPath: string;
  private readonly max: number;
  private readonly idleMs: number;

  constructor(dbPath: string, max: number, idleMs: number) {
    this.dbPath = dbPath;
    this.max = max;
    this.idleMs = idleMs;
  }

  open(sql: string, params: SqlParams): CursorOpened {
    if (this.cursors.size >= this.max) {
      throw new Error(`too many open cursors (max ${this.max}); close or drain one first`);
    }
    const db = this.idle.pop() ?? this.connect();
    try {
      db.exec("BEGIN");
      // The first read pins the snapshot; read the watermark in it.
      const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'changes'").get() as
        | { seq: number }
        | undefined;
      const stmt = db.prepare(sql);
      const rows = Array.isArray(params)
        ? stmt.iterate(...(params as SQLInputValue[]))
        : stmt.iterate(params as Record<string, SQLInputValue>);
      const cursorId = this.nextId++;
      this.cursors.set(cursorId, { db, rows, lastUsed: Date.now() });
      return { cursorId, seq: seqRow?.seq ?? 0 };
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      this.idle.push(db);
      throw classifySqliteError(err);
    }
  }

  next(cursorId: number, max: number): CursorPage {
    const c = this.cursors.get(cursorId);
    if (!c) throw new StoreClosed(`cursor ${cursorId} is closed`);
    c.lastUsed = Date.now();
    const rows: unknown[] = [];
    try {
      while (rows.length < max) {
        const r = c.rows.next();
        if (r.done) {
          this.close(cursorId);
          return { rows, done: true };
        }
        rows.push(r.value);
      }
    } catch (err) {
      this.close(cursorId);
      throw classifySqliteError(err);
    }
    return { rows, done: false };
  }

  close(cursorId: number): void {
    const c = this.cursors.get(cursorId);
    if (!c) return;
    this.cursors.delete(cursorId);
    // Finalize the iterator before ending the read transaction.
    c.rows.return?.();
    if (c.db.isTransaction) c.db.exec("COMMIT");
    this.idle.push(c.db);
  }

  /** Closes cursors nobody has read from for `idleMs`, so they can't pin the WAL forever. */
  sweep(now = Date.now()): void {
    for (const [id, c] of this.cursors) {
      if (now - c.lastUsed > this.idleMs) this.close(id);
    }
  }

  closeAll(): void {
    for (const id of [...this.cursors.keys()]) this.close(id);
    for (const db of this.idle.splice(0)) db.close();
  }

  private connect(): DatabaseSync {
    const db = new DatabaseSync(this.dbPath, { readOnly: true });
    registerPacking(db);
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;");
    return db;
  }
}
