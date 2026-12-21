// The importer's reading thread: copies 1.x's database, reads its index, then answers transcript
// requests one thread at a time, so a big import never holds the engine's event loop. Closing it
// deletes the copy. Worker-loadable: relative imports only.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { V1TranscriptProvider } from "./model.ts";
import { readIndex } from "./read.ts";
import { removeCopy, snapshotV1, V1SourceError } from "./snapshot.ts";
import { readTranscript } from "./transcript.ts";

export interface WorkerOpen {
  dbPath: string;
  copyPath: string;
  dir: string;
  caseless: boolean;
  busyTimeoutMs?: number;
}

export type WorkerRequest =
  { op: "transcript"; id: number; provider: V1TranscriptProvider; key: string } | { op: "close" };

const port = parentPort;
if (!port) throw new Error("import-v1/worker.ts must run in a worker thread");
const o = workerData as WorkerOpen;
let db: DatabaseSync | null = null;

function close() {
  try {
    db?.close();
  } catch {}
  db = null;
  removeCopy(o.copyPath);
}

try {
  const { bytes } = await snapshotV1(o.dbPath, o.copyPath, {
    ...(o.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: o.busyTimeoutMs }),
  });
  db = new DatabaseSync(o.copyPath, { readOnly: true });
  port.postMessage({ type: "opened", bytes, index: readIndex(db, o) });
} catch (err) {
  close();
  const problem = err instanceof V1SourceError ? err.problem : "unreadable";
  port.postMessage({ type: "failed", problem, message: (err as Error).message });
}

port.on("message", (m: WorkerRequest) => {
  if (m.op === "close") {
    close();
    port.close();
    return;
  }
  try {
    if (!db) throw new Error("1.x's database isn't open");
    port.postMessage({
      type: "transcript",
      id: m.id,
      value: readTranscript(db, m.provider, m.key),
    });
  } catch (err) {
    port.postMessage({ type: "transcript", id: m.id, error: (err as Error).message });
  }
});
