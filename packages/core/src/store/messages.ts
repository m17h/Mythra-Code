// The message API between the main thread (`store.ts`) and the DB worker (`worker.ts`).
// Types only, plus nothing the worker can't load natively.
import type { DeltaOpInput } from "@mythra/protocol";
import type { WireError } from "./errors.ts";
import type { Migration, MigrationReport } from "./migrate.ts";

/** What node:sqlite accepts as a bound value. Booleans and objects must be encoded first (`sql.ts`). */
export type SqlValue = null | number | bigint | string | Uint8Array;
export type SqlParams = readonly SqlValue[] | Readonly<Record<string, SqlValue>>;
export type Row = Record<string, SqlValue>;

/** One statement inside a transaction. A mismatched `expectChanges` rolls the whole thing back. */
export interface Write {
  sql: string;
  params?: SqlParams;
  expectChanges?: number;
}

/** A command receipt as the worker sees it; the main thread has already hashed the payload. */
export interface ReceiptKey {
  principal: string;
  commandId: string;
  method: string;
  payloadHash: string;
}

export interface TxMessage {
  command?: ReceiptKey;
  outcome: "applied" | "rejected";
  writes: readonly Write[];
  changes: readonly DeltaOpInput[];
  /** JSON text stored on the receipt and handed back to duplicates. */
  resultJson: string;
  at: string;
}

export interface CommittedChange {
  seq: number;
  op: DeltaOpInput;
}

export type TxReply =
  | { duplicate: false; appliedAt: string; seq: number; changes: CommittedChange[] }
  | {
      duplicate: true;
      appliedAt: string;
      seq: number;
      outcome: "applied" | "rejected";
      resultJson: string;
    };

/** One query of a read. */
export interface ReadQuery {
  sql: string;
  params?: SqlParams;
  /**
   * The place of an earlier query in the same read: its rows' `id`s are bound to `:ids`, as a JSON
   * array, instead of `params`. For `IN (SELECT value FROM json_each(:ids))`.
   */
  idsOf?: number;
}

export type Request =
  | { type: "tx"; tx: TxMessage }
  | { type: "all"; sql: string; params: SqlParams }
  | { type: "read"; queries: readonly ReadQuery[] }
  | { type: "cursorOpen"; sql: string; params: SqlParams }
  | { type: "cursorNext"; cursorId: number; max: number }
  | { type: "cursorClose"; cursorId: number }
  | { type: "close" };

export type Envelope = { id: number } & Request;

export type Reply =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; error: WireError };

export interface WorkerInit {
  dbPath: string;
  backupDir: string;
  keepBackups: number;
  migrations: readonly Migration[];
  /** Read cursors left idle longer than this are closed, so an abandoned one can't pin the WAL. */
  cursorIdleMs: number;
  maxCursors: number;
}

export type ReadyMessage =
  { ready: true; report: MigrationReport } | { ready: false; error: WireError };
