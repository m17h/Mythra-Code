// The engine's store, main-thread side. Everything goes to the DB worker as a message and comes back
// as a promise, so the event loop never waits on SQLite (PLAN.md section 2, decision 0001 §2.8).
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { DeltaOpInput } from "@mythra/protocol";
import { fromWireError, StorageUnavailable, StoreClosed } from "./errors.ts";
import { commandPayloadHash, formatWatermark } from "./hash.ts";
import type {
  ReadyMessage,
  Reply,
  Request,
  Row,
  SqlParams,
  TxReply,
  WorkerInit,
  Write,
} from "./messages.ts";
import type { Migration, MigrationReport } from "./migrate.ts";
import { MIGRATIONS } from "./schema/index.ts";

export interface StoreOptions {
  /** `~/.mythra/code` in production. Holds the DB, `backups/` and `blobs/`. */
  dataDir: string;
  dbFileName?: string;
  /** Prefix of every watermark; new per engine process. */
  instanceId?: string;
  migrations?: readonly Migration[];
  keepBackups?: number;
  /** The worker entry. The bundled engine passes its own built file. */
  workerUrl?: URL;
  cursorIdleMs?: number;
  maxCursors?: number;
  /** Called when writes start failing for disk reasons, and again when one succeeds. */
  onStorageState?: (state: "ok" | "unavailable", error?: StorageUnavailable) => void;
}

/** The command a transaction answers. Identity comes from the connection, never from `args`. */
export interface CommandInput {
  principal: string;
  id: string;
  method: string;
  args: unknown;
  expectRev?: number;
}

export interface TransactionInput {
  /** Omit for engine-internal changes (provider events, timers): no receipt is written. */
  command?: CommandInput;
  /** `rejected` stores a domain refusal as the receipt, so a retry gets the same refusal. */
  outcome?: "applied" | "rejected";
  writes?: readonly Write[];
  /** Delta ops to publish, in order. Each gets the next global sequence number. */
  changes?: readonly DeltaOpInput[];
  /** Stored on the receipt and returned to duplicates. Must be JSON-serializable. */
  result?: unknown;
  at?: string;
}

export interface PublishedChange {
  seq: number;
  watermark: string;
  op: DeltaOpInput;
}

export type TransactionResult =
  | {
      duplicate: false;
      appliedAt: string;
      watermark: string;
      /** Committed already: publish these, in order. */
      changes: PublishedChange[];
      result: unknown;
    }
  | {
      duplicate: true;
      appliedAt: string;
      watermark: string;
      outcome: "applied" | "rejected";
      result: unknown;
    };

export interface ReadCursor<T> extends AsyncIterable<T[]> {
  /** The position of the snapshot every page is read from. */
  readonly watermark: string;
  next(max?: number): Promise<{ rows: T[]; done: boolean }>;
  close(): Promise<void>;
}

const DEFAULT_PAGE = 500;

export class Store {
  readonly instanceId: string;
  readonly dbPath: string;
  readonly migration: MigrationReport;
  private readonly worker: Worker;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private nextId = 1;
  private dead: Error | null = null;
  private closing = false;
  private storageState: "ok" | "unavailable" = "ok";
  private readonly onStorageState: StoreOptions["onStorageState"];

  constructor(
    worker: Worker,
    dbPath: string,
    instanceId: string,
    migration: MigrationReport,
    opts: StoreOptions,
  ) {
    this.worker = worker;
    this.dbPath = dbPath;
    this.instanceId = instanceId;
    this.migration = migration;
    this.onStorageState = opts.onStorageState;
    worker.on("message", (m: Reply) => this.settle(m));
    worker.on("error", (e) =>
      this.fail(new StorageUnavailable("workerExited", `DB worker crashed: ${e.message}`)),
    );
    worker.on("exit", (code) =>
      this.fail(new StorageUnavailable("workerExited", `DB worker exited (${code})`)),
    );
  }

  watermarkAt(seq: number): string {
    return formatWatermark(this.instanceId, seq);
  }

  /** Writes domain rows, the command receipt and the change records in one transaction. */
  async transact(input: TransactionInput): Promise<TransactionResult> {
    const cmd = input.command;
    const reply = (await this.call({
      type: "tx",
      tx: {
        ...(cmd && {
          command: {
            principal: cmd.principal,
            commandId: cmd.id,
            method: cmd.method,
            payloadHash: commandPayloadHash(cmd.method, cmd.args, cmd.expectRev),
          },
        }),
        outcome: input.outcome ?? "applied",
        writes: input.writes ?? [],
        changes: input.changes ?? [],
        resultJson: JSON.stringify(input.result ?? null),
        at: input.at ?? new Date().toISOString(),
      },
    })) as TxReply;
    const watermark = this.watermarkAt(reply.seq);
    if (reply.duplicate) {
      const { appliedAt, outcome, resultJson } = reply;
      return { duplicate: true, appliedAt, watermark, outcome, result: JSON.parse(resultJson) };
    }
    return {
      duplicate: false,
      appliedAt: reply.appliedAt,
      watermark,
      changes: reply.changes.map((c) => ({ ...c, watermark: this.watermarkAt(c.seq) })),
      result: input.result ?? null,
    };
  }

  /** A small read. Use `cursor`/`pages` for anything that can grow. */
  all<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
    return this.call({ type: "all", sql, params }) as Promise<T[]>;
  }

  async get<T = Row>(sql: string, params: SqlParams = []): Promise<T | undefined> {
    return (await this.all<T>(sql, params))[0];
  }

  /** Several queries from one consistent state, plus the watermark of that state (snapshots). */
  async read(
    queries: readonly { sql: string; params?: SqlParams }[],
  ): Promise<{ watermark: string; results: Row[][] }> {
    const r = (await this.call({
      type: "read",
      queries: queries.map((q) => ({ sql: q.sql, params: q.params ?? [] })),
    })) as { seq: number; results: Row[][] };
    return { watermark: this.watermarkAt(r.seq), results: r.results };
  }

  async watermark(): Promise<string> {
    return (await this.read([])).watermark;
  }

  /** A paged read over one snapshot; writes keep committing between pages. Close it when done. */
  async cursor<T = Row>(
    sql: string,
    params: SqlParams = [],
    pageSize = DEFAULT_PAGE,
  ): Promise<ReadCursor<T>> {
    const opened = (await this.call({ type: "cursorOpen", sql, params })) as {
      cursorId: number;
      seq: number;
    };
    let done = false;
    const next = async (max = pageSize) => {
      if (done) return { rows: [] as T[], done: true };
      const page = (await this.call({ type: "cursorNext", cursorId: opened.cursorId, max })) as {
        rows: T[];
        done: boolean;
      };
      done = page.done;
      return page;
    };
    const close = async () => {
      if (done) return;
      done = true;
      await this.call({ type: "cursorClose", cursorId: opened.cursorId });
    };
    return {
      watermark: this.watermarkAt(opened.seq),
      next,
      close,
      async *[Symbol.asyncIterator]() {
        try {
          while (true) {
            const page = await next();
            if (page.rows.length > 0) yield page.rows;
            if (page.done) return;
          }
        } finally {
          await close();
        }
      },
    };
  }

  async close(): Promise<void> {
    if (this.dead || this.closing) return;
    this.closing = true;
    await this.call({ type: "close" });
    this.dead = new StoreClosed("store is closed");
    await this.worker.terminate();
  }

  private call(req: Request): Promise<unknown> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...req });
    });
  }

  private settle(m: Reply): void {
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.ok) {
      this.setStorage("ok");
      p.resolve(m.value);
      return;
    }
    const err = fromWireError(m.error);
    if (err instanceof StorageUnavailable) this.setStorage("unavailable", err);
    p.reject(err);
  }

  private fail(err: StorageUnavailable): void {
    if (this.dead) return;
    if (this.closing) {
      this.dead = new StoreClosed("store is closed");
      return;
    }
    this.dead = err;
    this.setStorage("unavailable", err);
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private setStorage(state: "ok" | "unavailable", err?: StorageUnavailable): void {
    if (state === this.storageState) return;
    this.storageState = state;
    this.onStorageState?.(state, err);
  }
}

/** Starts the DB worker, migrates (backing up first) and resolves once the store is usable. */
export async function openStore(opts: StoreOptions): Promise<Store> {
  mkdirSync(opts.dataDir, { recursive: true });
  const dbPath = join(opts.dataDir, opts.dbFileName ?? "mythra.db");
  const init: WorkerInit = {
    dbPath,
    backupDir: join(opts.dataDir, "backups"),
    keepBackups: opts.keepBackups ?? 3,
    migrations: opts.migrations ?? MIGRATIONS,
    cursorIdleMs: opts.cursorIdleMs ?? 60_000,
    maxCursors: opts.maxCursors ?? 8,
  };
  const worker = new Worker(opts.workerUrl ?? new URL("./worker.ts", import.meta.url), {
    workerData: init,
  });
  // Remove only our own listeners: Worker keeps internal ones that ref its port.
  let detach = () => {};
  const ready = await new Promise<ReadyMessage>((resolve, reject) => {
    const onExit = (code: number) =>
      reject(new StorageUnavailable("workerExited", `DB worker exited (${code})`));
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", onExit);
    detach = () => {
      worker.off("message", resolve);
      worker.off("error", reject);
      worker.off("exit", onExit);
    };
  }).finally(() => detach());
  if (!ready.ready) {
    await worker.terminate();
    throw fromWireError(ready.error);
  }
  return new Store(worker, dbPath, opts.instanceId ?? randomUUID(), ready.report, opts);
}
