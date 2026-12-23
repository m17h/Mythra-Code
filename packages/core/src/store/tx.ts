// The command transaction (PLAN.md section 2, protocol.md §4.1): domain rows, the command receipt and
// the ordered change records commit together or not at all. Runs inside the DB worker on the one
// writer connection, so transactions are serialized by construction.
//
// Worker-loadable: Node built-ins and relative files only.
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { CommandIdReused, classifySqliteError, GuardFailed } from "./errors.ts";
import type { CommittedChange, SqlParams, TxMessage, TxReply } from "./messages.ts";

interface StoredReceipt {
  payload_hash: string;
  outcome: "applied" | "rejected";
  result: string;
  change_seq: number;
  applied_at: string;
}

/**
 * The writer connection, with the pragmas from decision 0001 §2.8. The busy timeout comes first: until
 * it's set, anything else that has the file open for a moment (a database browser) fails the next line,
 * and with it the engine's start. The page cache holds 32 MB, taken only as pages are read. At
 * SQLite's 2 MB a bigger table reads its pages over and over: summing a usage history of 244,000
 * requests took five times as long (M7.6).
 */
export function openWriter(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA cache_size = -32768;
  `);
  return db;
}

/** Statements kept ready per connection: every SQL text the engine repeats, with room to spare. */
const MAX_STATEMENTS = 256;
const statements = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

/**
 * The statement for `sql`, compiled once per connection. The engine repeats the same few dozen texts,
 * and compiling one costs more than running it. Texts built from a list (`IN (?, ?)`) vary, so the
 * least recently used statement goes when the cache is full.
 */
function prepared(db: DatabaseSync, sql: string): StatementSync {
  let cache = statements.get(db);
  if (!cache) {
    cache = new Map();
    statements.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (stmt) cache.delete(sql);
  else stmt = db.prepare(sql);
  cache.set(sql, stmt);
  if (cache.size > MAX_STATEMENTS) cache.delete(cache.keys().next().value as string);
  return stmt;
}

/** Runs one statement with either positional or named parameters. */
export function runWrite(db: DatabaseSync, sql: string, params: SqlParams | undefined) {
  const stmt = prepared(db, sql);
  if (params === undefined) return stmt.run();
  if (Array.isArray(params)) return stmt.run(...(params as SQLInputValue[]));
  return stmt.run(params as Record<string, SQLInputValue>);
}

export function allRows(db: DatabaseSync, sql: string, params: SqlParams | undefined): unknown[] {
  const stmt = prepared(db, sql);
  if (params === undefined) return stmt.all();
  if (Array.isArray(params)) return stmt.all(...(params as SQLInputValue[]));
  return stmt.all(params as Record<string, SQLInputValue>);
}

/** The last change sequence ever assigned (0 for an empty log). Survives pruning of `changes`. */
export function currentSeq(db: DatabaseSync): number {
  const row = prepared(db, "SELECT seq FROM sqlite_sequence WHERE name = 'changes'").get() as
    | { seq: number }
    | undefined;
  return row?.seq ?? 0;
}

function findReceipt(db: DatabaseSync, principal: string, commandId: string) {
  return prepared(
    db,
    `SELECT payload_hash, outcome, result, change_seq, applied_at
       FROM command_receipts WHERE principal = ? AND command_id = ?`,
  ).get(principal, commandId) as StoredReceipt | undefined;
}

export function runTransaction(db: DatabaseSync, tx: TxMessage): TxReply {
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (err) {
    throw classifySqliteError(err);
  }
  try {
    const reply = apply(db, tx);
    db.exec("COMMIT");
    return reply;
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw classifySqliteError(err);
  }
}

function apply(db: DatabaseSync, tx: TxMessage): TxReply {
  const cmd = tx.command;
  if (cmd) {
    const prior = findReceipt(db, cmd.principal, cmd.commandId);
    if (prior) {
      if (prior.payload_hash !== cmd.payloadHash) throw new CommandIdReused(cmd.commandId);
      return {
        duplicate: true,
        appliedAt: prior.applied_at,
        seq: prior.change_seq,
        outcome: prior.outcome,
        resultJson: prior.result,
      };
    }
  }

  tx.writes.forEach((w, i) => {
    const { changes } = runWrite(db, w.sql, w.params);
    if (w.expectChanges !== undefined && Number(changes) !== w.expectChanges) {
      throw new GuardFailed(i, w.expectChanges, Number(changes));
    }
  });

  const insertChange = prepared(
    db,
    `INSERT INTO changes (at, principal, command_id, op, entity_type, entity_id, body)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const committed: CommittedChange[] = tx.changes.map((op) => {
    const { type, id } = entityOf(op);
    const { lastInsertRowid } = insertChange.run(
      tx.at,
      cmd?.principal ?? null,
      cmd?.commandId ?? null,
      op.op,
      type,
      id,
      JSON.stringify(op),
    );
    return { seq: Number(lastInsertRowid), op };
  });
  const seq = committed.at(-1)?.seq ?? currentSeq(db);

  if (cmd) {
    prepared(
      db,
      `INSERT INTO command_receipts
         (principal, command_id, method, payload_hash, outcome, result, change_seq, applied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      cmd.principal,
      cmd.commandId,
      cmd.method,
      cmd.payloadHash,
      tx.outcome,
      tx.resultJson,
      seq,
      tx.at,
    );
  }
  return { duplicate: false, appliedAt: tx.at, seq, changes: committed };
}

function entityOf(op: TxMessage["changes"][number]): { type: string | null; id: string } {
  switch (op.op) {
    case "upsert":
    case "remove":
      return { type: op.ref.type, id: op.ref.id };
    case "text":
      return { type: "item", id: op.itemId };
    case "output":
      return { type: null, id: op.outputId };
  }
}
