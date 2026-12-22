// What the perf harness and its engine process say to each other over Node's IPC channel.
export type EngineOp =
  /** Fills the run folder; answers with the streaming threads' ids, the long one first. */
  | { op: "seed" }
  /** Sends each thread a message and waits until all of them stream. */
  | { op: "stream"; threadIds: string[] }
  | { op: "stop"; threadIds: string[] }
  | { op: "stats" }
  /** Starts timing one-row reads; `probed` ends it and answers with the waits, in ms. */
  | { op: "probe" }
  | { op: "probed" }
  | { op: "exit" };

export type EngineReply =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

export interface EngineStats {
  /** The engine's own clock, ms. */
  at: number;
  /** CPU time of the whole process, the DB worker included, ms. */
  cpuMs: number;
  rss: number;
  heapUsed: number;
  /** Text flushes committed so far. */
  flushes: number;
}
