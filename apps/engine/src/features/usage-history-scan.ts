// One usage-history scan (decisions/0012): list the provider logs, read the changed ones in a few
// worker threads (largest first), and write what they return in small transactions on the write
// lane, so a Stop or any other write waits at most one batch. Each log's cursor commits with its
// rows: a scan cut short resumes where it stopped and counts nothing twice.
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { history } from "@mythra/usage";
import type { Attached } from "./base.ts";

type ScanRequest = history.ScanRequest;
type ScanReply = history.ScanReply;
type ScannedFile = history.ScannedFile;
type FileCursor = history.FileCursor;
type LogFile = history.LogFile;
/** A request before the pool numbers it (distributes over the union). */
type Unnumbered<T> = T extends unknown ? Omit<T, "id"> : never;

/** A transaction holds about this many requests. */
const BATCH_ROWS = 4000;

/**
 * The workers, each reading one log at a time. One starts with the first log it gets: most scans find
 * a changed log or two, and starting all six takes 0.2 s of CPU time.
 */
class Pool {
  readonly size: number;
  readonly #url: URL;
  readonly #workers: Worker[] = [];
  readonly #waiting = new Map<number, (r: ScanReply) => void>();
  #seq = 0;
  #failed: Error | null = null;

  constructor(url: URL, size: number) {
    this.#url = url;
    this.size = size;
  }

  #start(): Worker {
    const w = new Worker(this.#url);
    w.on("message", (r: ScanReply) => {
      const done = this.#waiting.get(r.id);
      this.#waiting.delete(r.id);
      done?.(r);
    });
    w.on("error", (err) => this.#fail(err));
    return w;
  }

  #fail(err: Error): void {
    this.#failed = err;
    for (const [id, done] of this.#waiting) done({ id, ok: false, error: err.message });
    this.#waiting.clear();
  }

  call(worker: number, req: Unnumbered<ScanRequest>): Promise<ScanReply> {
    if (this.#failed) return Promise.resolve({ id: 0, ok: false, error: this.#failed.message });
    this.#workers[worker] ??= this.#start();
    const w = this.#workers[worker];
    const id = ++this.#seq;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      w.postMessage({ ...req, id });
    });
  }

  async close(): Promise<void> {
    this.#fail(new Error("the scan stopped"));
    await Promise.all(this.#workers.map((w) => w.terminate()));
  }
}

export interface ScanOptions {
  readonly workerUrl: URL;
  readonly roots: history.LogRoots;
  /** The extra account (M3.38) whose folder holds a log; null for the user's own sign-in. */
  readonly accountOf?: ((path: string) => string | null) | undefined;
  readonly workers?: number | undefined;
  /** Aborting it (the engine closing) ends the workers at once; unstored logs wait for next time. */
  readonly signal: AbortSignal;
}

export interface ScanProgress {
  files: number;
  filesDone: number;
  rows: number;
}

export interface ScanOutcome {
  /** Whether each family's log folder exists. */
  readonly found: Record<history.LogFamily, boolean>;
  readonly files: number;
  readonly rows: number;
  readonly malformed: number;
  readonly oversized: number;
  readonly failures: string[];
}

const changed = (f: LogFile, c: FileCursor | undefined) =>
  !c || c.size !== f.size || c.mtimeMs !== f.mtimeMs;

/**
 * Statements that store one scanned log, cursor included. A request two accounts' folders hold (a
 * conversation carried between them) keeps the account it was first stored with, and the user's own
 * sign-in over an extra account's, so the answer doesn't depend on which log was read first.
 */
function storeFile(
  f: ScannedFile,
  account: string | null,
): { sql: string; params: (string | number | null)[] }[] {
  return [
    {
      sql: `INSERT INTO usage_history_folders (path, project)
              SELECT value ->> 0, value ->> 1 FROM json_each(?) WHERE true
              ON CONFLICT (path) DO NOTHING`,
      params: [JSON.stringify(f.projects)],
    },
    {
      sql: `INSERT INTO usage_history_sessions (session)
              SELECT DISTINCT value ->> 5 FROM json_each(?) WHERE value ->> 5 IS NOT NULL
              ON CONFLICT (session) DO NOTHING`,
      params: [f.rows],
    },
    {
      // What the log said about its sessions (M3.37): a sub-agent's root, who paid. A later read
      // that says nothing keeps what an earlier one said.
      sql: `INSERT INTO usage_history_sessions (session, root, billing)
              SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?) WHERE true
              ON CONFLICT (session) DO UPDATE SET
                root = coalesce(excluded.root, root),
                billing = coalesce(excluded.billing, billing)`,
      params: [JSON.stringify(f.sessions)],
    },
    {
      sql: `INSERT INTO usage_history (id, at, provider, model, folder_id, session_id, input, output,
                cache_read, cache_write, cache_write_long, reasoning, account)
              SELECT r.value ->> 0, r.value ->> 1, r.value ->> 2, r.value ->> 3,
                (SELECT id FROM usage_history_folders WHERE path = r.value ->> 4),
                (SELECT id FROM usage_history_sessions WHERE session = r.value ->> 5),
                r.value ->> 6, r.value ->> 7, r.value ->> 8, r.value ->> 9, r.value ->> 10,
                r.value ->> 11, ?
              FROM json_each(?) r WHERE true
              ON CONFLICT (id) DO UPDATE SET
                at = min(at, excluded.at),
                account = CASE WHEN excluded.account IS NULL THEN NULL ELSE account END,
                folder_id = coalesce(folder_id, excluded.folder_id),
                session_id = coalesce(session_id, excluded.session_id),
                input = max(input, excluded.input),
                output = max(output, excluded.output),
                cache_read = max(cache_read, excluded.cache_read),
                cache_write = max(cache_write, excluded.cache_write),
                cache_write_long = max(cache_write_long, excluded.cache_write_long),
                reasoning = max(reasoning, excluded.reasoning)`,
      params: [account, f.rows],
    },
    {
      sql: `INSERT INTO usage_history_files (path, family, cursor) VALUES (?, ?, ?)
              ON CONFLICT (path) DO UPDATE SET family = excluded.family, cursor = excluded.cursor`,
      params: [f.path, f.family, JSON.stringify(f.cursor)],
    },
  ];
}

/** Runs one scan; `progress` is called once the logs are listed and after each stored batch. */
export async function runScan(
  a: Attached,
  o: ScanOptions,
  progress: (p: ScanProgress) => void,
): Promise<ScanOutcome> {
  const size = o.workers ?? Math.min(6, Math.max(1, Math.floor(availableParallelism() / 2)));
  const pool = new Pool(o.workerUrl, size);
  const stopped = () => o.signal.aborted;
  const abort = () => void pool.close();
  o.signal.addEventListener("abort", abort, { once: true });
  const failures: string[] = [];
  let malformed = 0;
  let oversized = 0;
  try {
    const listed = await pool.call(0, { kind: "discover", roots: o.roots });
    if (!listed.ok || !("discovery" in listed)) {
      throw new Error(listed.ok ? "no discovery" : listed.error);
    }
    const rows = await a.store.all<{ path: string; cursor: string }>(
      "SELECT path, cursor FROM usage_history_files",
    );
    const cursors = new Map(rows.map((r) => [r.path, JSON.parse(r.cursor) as FileCursor]));
    const remaining = (f: LogFile) =>
      f.size - (f.path.endsWith(".zst") ? 0 : (cursors.get(f.path)?.offset ?? 0));
    const todo = listed.discovery.files
      .filter((f) => changed(f, cursors.get(f.path)))
      .sort((x, y) => remaining(y) - remaining(x));
    const p: ScanProgress = { files: todo.length, filesDone: 0, rows: 0 };
    progress(p);

    // Results wait here until a batch is full; one batch commits at a time.
    let pending: ScannedFile[] = [];
    let pendingRows = 0;
    let commits: Promise<void> = Promise.resolve();
    let writeError: unknown = null;
    const flush = () => {
      const batch = pending;
      pending = [];
      pendingRows = 0;
      if (batch.length === 0) return;
      commits = commits
        .then(async () => {
          if (stopped() || writeError) return;
          await a.write((tx) => {
            for (const f of batch) tx.write(...storeFile(f, o.accountOf?.(f.path) ?? null));
          });
          p.filesDone += batch.length;
          p.rows += batch.reduce((n, f) => n + f.count, 0);
          progress(p);
        })
        .catch((err: unknown) => {
          writeError ??= err;
        });
    };

    let next = 0;
    await Promise.all(
      Array.from({ length: pool.size }, async (_, worker) => {
        while (!stopped() && !writeError) {
          const f = todo[next++];
          if (!f) return;
          const reply = await pool.call(worker, {
            kind: "scan",
            path: f.path,
            family: f.family,
            cursor: cursors.get(f.path) ?? null,
          });
          if (!reply.ok) {
            failures.push(reply.error);
            continue;
          }
          if (!("file" in reply)) continue;
          malformed += reply.file.malformed;
          oversized += reply.file.oversized;
          pending.push(reply.file);
          pendingRows += reply.file.count;
          if (pendingRows >= BATCH_ROWS) flush();
        }
      }),
    );
    flush();
    await commits;
    if (writeError) throw writeError;
    return {
      found: listed.discovery.found,
      files: todo.length,
      rows: p.rows,
      malformed,
      oversized,
      failures,
    };
  } finally {
    o.signal.removeEventListener("abort", abort);
    await pool.close();
  }
}
