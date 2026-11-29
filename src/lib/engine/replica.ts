/**
 * Client-side replica of one engine thread stream.
 *
 * `applyThreadEvent` is a pure reducer: given the replica built so far and the
 * next envelope from a `thread:<id>` stream, it returns the next replica, or
 * rejects the envelope without changing anything. A rejected envelope means
 * the client's copy can no longer be trusted (a gap in `seq`, a new `epoch`,
 * an append for a row it never saw), so the client re-subscribes without a
 * resume point and seeds a fresh replica from the snapshot.
 *
 * This becomes the UI-side store when the engine moves to its own webview
 * (wave 4 in docs/architecture/backend-split.md). It never mutates its input:
 * in-process streams hand the task store's own immutable row objects to every
 * subscriber, so writing to one would corrupt the store.
 *
 * Only type imports here, so the reducer runs under `node --test` as is.
 */
import type { Activity, ChatMessage } from "../../types";
import type {
  EngineApproval,
  EngineEventEnvelope,
  EngineQueuedTurn,
  EngineStreamKey,
  EngineSubscribeResult,
  EngineThreadFrame,
  EngineThreadState,
} from "./protocol";

export interface ThreadReplicaHistory {
  hasMore: boolean;
  cursor?: string;
}

export interface ThreadReplica extends EngineThreadState {
  stream: EngineStreamKey;
  threadId: string;
  epoch: string;
  /** Sequence of the last event folded into this replica. */
  seq: number;
  messages: ChatMessage[];
  activities: Activity[];
  approvals: EngineApproval[];
  queuedTurns: EngineQueuedTurn[];
  history: ThreadReplicaHistory;
}

export type ThreadReplicaRejection =
  /** Envelope belongs to another stream. */
  | "wrong_stream"
  /** The producer restarted the stream; local state is from a dead epoch. */
  | "epoch_changed"
  /** One or more events between the replica and this envelope are missing. */
  | "gap"
  /** A frame appended text to, or otherwise referred to, a row this replica never saw. */
  | "missing_row"
  /** Not a thread-stream event, or a thread event for another thread. */
  | "unexpected_event";

export type ThreadReplicaResult =
  | { status: "applied"; state: ThreadReplica }
  /** Already folded in (replay overlap). Safe to ignore. */
  | { status: "duplicate"; state: ThreadReplica }
  | { status: "rejected"; state: ThreadReplica; reason: ThreadReplicaRejection };

type SnapshotEvent = Extract<NonNullable<EngineSubscribeResult["snapshot"]>, { type: "thread.snapshot" }>;

export function threadIdOfStream(stream: EngineStreamKey): string | null {
  return stream.startsWith("thread:") && stream.length > "thread:".length ? stream.slice("thread:".length) : null;
}

/** Seed a replica from a `thread.snapshot` taken at (`epoch`, `seq`). */
export function replicaFromSnapshot(stream: EngineStreamKey, epoch: string, seq: number, snapshot: SnapshotEvent): ThreadReplica {
  const frame = snapshot.frame;
  return {
    stream,
    threadId: snapshot.threadId,
    epoch,
    seq,
    ...stateOf(frame),
    messages: frame.reset.messages,
    activities: frame.reset.activities,
    approvals: frame.approvals ?? [],
    queuedTurns: frame.queuedTurns ?? [],
    history: historyOf(frame.history),
  };
}

/**
 * Fold a subscribe result into a replica: a snapshot replaces whatever the
 * client had, and a replay is applied envelope by envelope. Returns `null`
 * when there is neither a snapshot nor a replica to resume, which means the
 * producer answered a resume the client did not ask for.
 */
export function applySubscribeResult(
  state: ThreadReplica | null,
  stream: EngineStreamKey,
  result: EngineSubscribeResult,
): ThreadReplicaResult | null {
  if (result.snapshot) {
    if (result.snapshot.type !== "thread.snapshot") return null;
    return { status: "applied", state: replicaFromSnapshot(stream, result.epoch, result.seq, result.snapshot) };
  }
  if (!state) return null;
  if (state.epoch !== result.epoch) return { status: "rejected", state, reason: "epoch_changed" };
  let current: ThreadReplicaResult = { status: "duplicate", state };
  for (const envelope of result.replay ?? []) {
    const next = applyThreadEvent(current.state, envelope);
    if (next.status === "rejected") return next;
    if (next.status === "applied") current = next;
  }
  if (current.state.seq !== result.seq) return { status: "rejected", state, reason: "gap" };
  return current;
}

/**
 * Apply one envelope. Ordering within a frame is fixed: `reset`, then
 * removals, then upserts (in place when the id exists, otherwise appended in
 * frame order), then text appends; approvals, queue and history replace.
 */
export function applyThreadEvent(state: ThreadReplica, envelope: EngineEventEnvelope): ThreadReplicaResult {
  if (envelope.stream !== state.stream) return { status: "rejected", state, reason: "wrong_stream" };
  if (envelope.epoch !== state.epoch) return { status: "rejected", state, reason: "epoch_changed" };
  if (envelope.seq <= state.seq) return { status: "duplicate", state };
  if (envelope.seq !== state.seq + 1) return { status: "rejected", state, reason: "gap" };
  const event = envelope.event;
  const advance = (next: Partial<ThreadReplica>): ThreadReplicaResult => ({ status: "applied", state: { ...state, ...next, seq: envelope.seq } });
  switch (event.type) {
    case "thread.snapshot":
      if (event.threadId !== state.threadId) return { status: "rejected", state, reason: "unexpected_event" };
      return { status: "applied", state: replicaFromSnapshot(state.stream, state.epoch, envelope.seq, event) };
    case "thread.frame": {
      if (event.threadId !== state.threadId) return { status: "rejected", state, reason: "unexpected_event" };
      const next = applyFrame(state, event.frame);
      return next ? { status: "applied", state: { ...next, seq: envelope.seq } } : { status: "rejected", state, reason: "missing_row" };
    }
    case "turn.started":
    case "turn.completed":
      if (event.threadId !== state.threadId) return { status: "rejected", state, reason: "unexpected_event" };
      // Lifecycle markers are derivable from frames; they carry no row state.
      return advance({});
    case "engine.recovering":
      return advance({ availability: "recovering" });
    case "engine.ready":
      return advance({});
    default:
      return { status: "rejected", state, reason: "unexpected_event" };
  }
}

function applyFrame(state: ThreadReplica, frame: EngineThreadFrame): ThreadReplica | null {
  let messages = frame.reset ? frame.reset.messages : state.messages;
  let activities = frame.reset ? frame.reset.activities : state.activities;
  if (frame.removeMessageIds?.length) messages = removeIds(messages, frame.removeMessageIds);
  if (frame.removeActivityIds?.length) activities = removeIds(activities, frame.removeActivityIds);
  if (frame.upsertMessages?.length) messages = upsertRows(messages, frame.upsertMessages);
  if (frame.upsertActivities?.length) activities = upsertRows(activities, frame.upsertActivities);
  if (frame.appendMessageText?.length) {
    const next = appendText(messages, frame.appendMessageText, (row, text) => ({ ...row, text: row.text + text }));
    if (!next) return null;
    messages = next;
  }
  if (frame.appendReasoningText?.length) {
    const next = appendText(activities, frame.appendReasoningText, (row, text) => ({ ...row, detail: (row.detail ?? "") + text }));
    if (!next) return null;
    activities = next;
  }
  return {
    ...state,
    ...stateOf(frame),
    messages,
    activities,
    approvals: frame.approvals ?? state.approvals,
    queuedTurns: frame.queuedTurns ?? state.queuedTurns,
    history: frame.history ? historyOf(frame.history) : state.history,
  };
}

function stateOf(frame: EngineThreadState): EngineThreadState {
  return {
    status: frame.status,
    availability: frame.availability,
    activeTurnId: frame.activeTurnId,
    ...(frame.assistantOutputActive !== undefined ? { assistantOutputActive: frame.assistantOutputActive } : {}),
    workingStartedAt: frame.workingStartedAt,
    error: frame.error,
  };
}

function historyOf(history: EngineThreadFrame["history"]): ThreadReplicaHistory {
  if (!history) return { hasMore: false };
  return history.cursor !== undefined ? { hasMore: history.hasMore, cursor: history.cursor } : { hasMore: history.hasMore };
}

function removeIds<T extends { id: string }>(rows: T[], ids: readonly string[]): T[] {
  const drop = new Set(ids);
  const next = rows.filter((row) => !drop.has(row.id));
  return next.length === rows.length ? rows : next;
}

/** Streaming touches the newest rows, so search from the end. */
function lastIndexOfId<T extends { id: string }>(rows: readonly T[], id: string): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (rows[index].id === id) return index;
  return -1;
}

function upsertRows<T extends { id: string }>(rows: T[], upserts: readonly T[]): T[] {
  const next = [...rows];
  for (const row of upserts) {
    const index = lastIndexOfId(next, row.id);
    if (index >= 0) next[index] = row;
    else next.push(row);
  }
  return next;
}

function appendText<T extends { id: string }>(rows: T[], appends: readonly { id: string; text: string }[], grow: (row: T, text: string) => T): T[] | null {
  const next = [...rows];
  for (const append of appends) {
    const index = lastIndexOfId(next, append.id);
    if (index < 0) return null;
    next[index] = grow(next[index], append.text);
  }
  return next;
}
