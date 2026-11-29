/**
 * Mythra engine: public entry for the engine boundary
 * (docs/architecture/backend-split.md).
 *
 * Nothing in the app imports this module yet, so it has no runtime effect.
 *
 * ## Dev self-check
 *
 * `engineSelfCheck(threadIds?)` subscribes to each thread's engine stream,
 * folds every envelope into a replica with `applyThreadEvent`, and after each
 * one compares the replica with `useTaskStore.getState().tasks[id]` field by
 * field (status fields, every message and activity row, approvals, queue,
 * history). It resolves after each thread finishes one turn (or times out)
 * with a report per thread; `ok: true` means no mismatch and no rejected
 * envelope.
 *
 * How to run it against live turns (dev build only, `npm run desktop`):
 *
 * 1. Open the conversation to check and open the web inspector console.
 * 2. Load the module from the dev server and start the check before sending:
 *
 *        const engine = await import("/src/lib/engine/index.ts");
 *        const run = engine.engineSelfCheck(); // the active thread, or pass ids
 *
 * 3. Send a prompt that streams text and runs a tool (for example "Read
 *    package.json and summarize it in three paragraphs"). Then:
 *
 *        console.log(JSON.stringify(await run, null, 2));
 *
 *    Expect `ok: true`, `frames > 0`, `endedBy: "turn.completed"`, an empty
 *    `mismatches` array, and `maxFrameBytes` far below `ringBytes`
 *    (per-token frames are a few hundred bytes).
 * 4. Repeat in a Claude conversation and in a Codex conversation. To check
 *    several at once, pass their ids:
 *    `engine.engineSelfCheck(["<claude thread id>", "<codex thread id>"])`.
 * 5. Quiet-thread check: `engine.engineSelfCheck([idleThreadId], { untilTurnCompleted: false, timeoutMs: 10000 })`
 *    while another thread streams; expect `frames: 0`.
 *
 * The check pins each transcript while it runs and releases it at the end.
 */
import type { Activity, ChatMessage } from "../../types";
import { useTaskStore, type ThreadTaskState } from "../taskStore";
import type { EngineEventEnvelope, EngineTransport } from "./protocol";
import { applySubscribeResult, applyThreadEvent, type ThreadReplica } from "./replica";
import {
  estimateEventBytes,
  projectApprovals,
  projectHistory,
  projectQueuedTurns,
  projectThreadState,
  THREAD_RING_MAX_BYTES,
} from "./threadStream";
import { createLocalEngineTransport } from "./localTransport";

export type * from "./protocol";
export { ENGINE_PROTOCOL_VERSION } from "./protocol";
export * from "./replica";
export * from "./threadStream";
export * from "./localTransport";

export interface EngineSelfCheckOptions {
  /** Default: stop after the first `turn.completed` on each thread. */
  untilTurnCompleted?: boolean;
  /** Default 10 minutes. */
  timeoutMs?: number;
  /** Default: a fresh in-process transport with no handlers. */
  transport?: EngineTransport;
  /** The check refuses to run in production builds unless this is set (tests). */
  allowOutsideDev?: boolean;
  /** Stop recording after this many mismatches per thread. Default 50. */
  maxMismatches?: number;
}

export interface EngineSelfCheckMismatch {
  seq: number;
  field: string;
  expected?: unknown;
  actual?: unknown;
}

export interface EngineSelfCheckReport {
  threadId: string;
  ok: boolean;
  endedBy: "turn.completed" | "timeout";
  frames: number;
  turnsCompleted: number;
  maxFrameBytes: number;
  ringBytes: number;
  mismatches: EngineSelfCheckMismatch[];
}

function isDevBuild(): boolean {
  try { return import.meta.env?.DEV === true; } catch { return false; }
}

export async function engineSelfCheck(threadIds?: string[], options: EngineSelfCheckOptions = {}): Promise<EngineSelfCheckReport[]> {
  if (!isDevBuild() && !options.allowOutsideDev) throw new Error("engineSelfCheck is a development diagnostic.");
  const ids = threadIds?.length ? threadIds : [useTaskStore.getState().activeThreadId].filter((id): id is string => Boolean(id));
  if (!ids.length) throw new Error("engineSelfCheck needs a thread id (no conversation is active).");
  const owned = options.transport ? null : createLocalEngineTransport({ handlers: {} });
  const transport = options.transport ?? owned!;
  try {
    return await Promise.all(ids.map((threadId) => checkThread(transport, threadId, options)));
  } finally {
    owned?.dispose();
  }
}

async function checkThread(transport: EngineTransport, threadId: string, options: EngineSelfCheckOptions): Promise<EngineSelfCheckReport> {
  const untilTurnCompleted = options.untilTurnCompleted ?? true;
  const maxMismatches = options.maxMismatches ?? 50;
  const stream = `thread:${threadId}` as const;
  const report: EngineSelfCheckReport = { threadId, ok: false, endedBy: "timeout", frames: 0, turnsCompleted: 0,
    maxFrameBytes: 0, ringBytes: THREAD_RING_MAX_BYTES, mismatches: [] };
  const record = (mismatches: EngineSelfCheckMismatch[]) => {
    for (const mismatch of mismatches) if (report.mismatches.length < maxMismatches) report.mismatches.push(mismatch);
  };
  let replica: ThreadReplica | null = null;
  let finish: (() => void) | null = null;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const pending: EngineEventEnvelope[] = [];
  const onEvent = (envelope: EngineEventEnvelope) => {
    if (!replica) { pending.push(envelope); return; }
    consume(envelope);
  };
  const consume = (envelope: EngineEventEnvelope) => {
    if (!replica) return;
    if (envelope.event.type === "thread.frame") {
      report.frames += 1;
      report.maxFrameBytes = Math.max(report.maxFrameBytes, estimateEventBytes(envelope.event));
    }
    const applied = applyThreadEvent(replica, envelope);
    if (applied.status === "rejected") {
      record([{ seq: envelope.seq, field: "envelope", expected: "applied", actual: applied.reason }]);
      finish?.();
      return;
    }
    replica = applied.state;
    record(compareReplica(replica, useTaskStore.getState().tasks[threadId]));
    if (envelope.event.type === "turn.completed") {
      report.turnsCompleted += 1;
      if (untilTurnCompleted) { report.endedBy = "turn.completed"; finish?.(); }
    }
  };
  const { result, unsubscribe } = await transport.subscribe({ stream }, onEvent);
  const seeded = applySubscribeResult(null, stream, result);
  if (!seeded || seeded.status === "rejected") {
    unsubscribe();
    report.mismatches.push({ seq: result.seq, field: "subscribe", expected: "snapshot", actual: seeded?.status ?? "none" });
    return report;
  }
  replica = seeded.state;
  record(compareReplica(replica, useTaskStore.getState().tasks[threadId]));
  for (const envelope of pending.splice(0)) consume(envelope);
  const timer = setTimeout(() => finish?.(), options.timeoutMs ?? 10 * 60_000);
  try {
    await done;
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
  if (replica) record(compareReplica(replica, useTaskStore.getState().tasks[threadId]));
  report.ok = report.mismatches.length === 0;
  return report;
}

/** Field-by-field comparison of a replica with the task it mirrors. */
export function compareReplica(replica: ThreadReplica, task: ThreadTaskState | undefined): EngineSelfCheckMismatch[] {
  const mismatches: EngineSelfCheckMismatch[] = [];
  const seq = replica.seq;
  const expectedState = projectThreadState(task);
  for (const key of ["status", "availability", "activeTurnId", "assistantOutputActive", "workingStartedAt", "error"] as const) {
    if (!Object.is(replica[key], expectedState[key])) mismatches.push({ seq, field: key, expected: expectedState[key], actual: replica[key] });
  }
  compareRows(seq, "messages", replica.messages, task?.messages ?? [], mismatches);
  compareRows(seq, "activities", replica.activities, task?.activities ?? [], mismatches);
  compareRows(seq, "approvals", replica.approvals, projectApprovals(task), mismatches);
  compareRows(seq, "queuedTurns", replica.queuedTurns, projectQueuedTurns(task), mismatches);
  const history = projectHistory(task);
  if (replica.history.hasMore !== history.hasMore || replica.history.cursor !== history.cursor) {
    mismatches.push({ seq, field: "history", expected: history, actual: replica.history });
  }
  return mismatches;
}

type Row = ChatMessage | Activity | object;

function compareRows(seq: number, field: string, actual: readonly Row[], expected: readonly Row[], mismatches: EngineSelfCheckMismatch[]): void {
  if (actual.length !== expected.length) {
    mismatches.push({ seq, field: `${field}.length`, expected: expected.length, actual: actual.length });
  }
  const length = Math.min(actual.length, expected.length);
  for (let index = 0; index < length; index += 1) {
    const a = actual[index] as Record<string, unknown>;
    const b = expected[index] as Record<string, unknown>;
    if (a === b) continue;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (Object.is(a[key], b[key]) || sameJson(a[key], b[key])) continue;
      mismatches.push({ seq, field: `${field}[${index}].${key}`, expected: b[key], actual: a[key] });
    }
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}
