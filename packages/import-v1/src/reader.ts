// The engine's side of the reading thread (worker.ts): open copies 1.x's database and reads its
// index; transcripts are asked for one at a time; close deletes the copy.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { V1Index, V1Transcript, V1TranscriptProvider } from "./model.ts";
import { v1DbPath } from "./paths.ts";
import { V1SourceError, type V1SourceProblem } from "./snapshot.ts";
import type { WorkerOpen, WorkerRequest } from "./worker.ts";

export interface V1Reader {
  readonly index: V1Index;
  /** The size of 1.x's database file. */
  readonly bytes: number;
  /** One Claude or Cursor transcript; null when 1.x no longer had it. Rejects when unreadable. */
  transcript(provider: V1TranscriptProvider, key: string): Promise<V1Transcript | null>;
  /** Ends the reading thread and deletes the copy. */
  close(): Promise<void>;
}

export interface OpenV1ReaderOptions {
  /** 1.x's data folder (`defaultV1Dir()`). */
  dir: string;
  /** A private folder for the copy (the engine's own data folder). */
  scratchDir: string;
  /** Compare folders without case; Windows and macOS by default. */
  caseless?: boolean;
  /** The worker entry when bundled; `worker.ts` beside this file otherwise. */
  workerUrl?: URL;
  busyTimeoutMs?: number;
}

type FromWorker =
  | { type: "opened"; bytes: number; index: V1Index }
  | { type: "failed"; problem: V1SourceProblem; message: string }
  | { type: "transcript"; id: number; value?: V1Transcript | null; error?: string };

/** Copies 1.x's database and reads its index. Rejects with `V1SourceError` when it can't. */
export function openV1Reader(o: OpenV1ReaderOptions): Promise<V1Reader> {
  mkdirSync(o.scratchDir, { recursive: true });
  const data: WorkerOpen = {
    dbPath: v1DbPath(o.dir),
    copyPath: join(o.scratchDir, "v1-copy.sqlite3"),
    dir: o.dir,
    caseless: o.caseless ?? (process.platform === "win32" || process.platform === "darwin"),
    ...(o.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: o.busyTimeoutMs }),
  };
  const worker = new Worker(o.workerUrl ?? new URL("./worker.ts", import.meta.url), {
    workerData: data,
  });
  const pending = new Map<number, (m: FromWorker & { type: "transcript" }) => void>();
  let next = 0;
  let ended: Error | null = null;
  const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  const fail = (err: Error) => {
    ended ??= err;
    for (const settle of pending.values())
      settle({ type: "transcript", id: -1, error: err.message });
    pending.clear();
  };
  worker.on("error", fail);
  void exited.then(() => fail(new Error("the reading thread ended")));

  return new Promise<V1Reader>((resolve, reject) => {
    worker.on("message", (m: FromWorker) => {
      if (m.type === "transcript") {
        pending.get(m.id)?.(m);
        pending.delete(m.id);
        return;
      }
      if (m.type === "failed") {
        void worker.terminate();
        reject(new V1SourceError(m.problem, m.message));
        return;
      }
      resolve({
        index: m.index,
        bytes: m.bytes,
        transcript(provider, key) {
          if (ended) return Promise.reject(ended);
          const id = next++;
          return new Promise((res, rej) => {
            pending.set(id, (r) => (r.error ? rej(new Error(r.error)) : res(r.value ?? null)));
            worker.postMessage({ op: "transcript", id, provider, key } satisfies WorkerRequest);
          });
        },
        async close() {
          if (!ended) worker.postMessage({ op: "close" } satisfies WorkerRequest);
          await exited;
        },
      });
    });
    worker.once("error", (err) => reject(new V1SourceError("unreadable", err.message)));
    void exited.then(() => reject(new V1SourceError("unreadable", "the reading thread ended")));
  });
}
