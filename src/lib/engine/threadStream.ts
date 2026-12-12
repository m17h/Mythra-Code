/**
 * Engine thread streams: per-thread sequenced event streams produced from the
 * renderer's task store, outside React.
 *
 * A stream exists only while it has subscribers. While it exists it holds:
 * a random `epoch`, a gap-free `seq` counter, a bounded ring of envelopes for
 * resume, a transcript pin (so the task store never evicts what a viewer is
 * reading), and the last task object it diffed against.
 *
 * Frames are produced by reference diffing. Task store updates are immutable,
 * so an unchanged row keeps its object identity and costs one `===` check; a
 * changed row is classified as a text append when only its text grew, and as
 * an upsert otherwise. Nothing here serializes rows to compare them. A store
 * update that leaves every projected field of a thread untouched (usage, diff,
 * agents, `updatedAt`…) produces no frame, so a quiet thread is silent.
 *
 * In-process frames carry the task store's own row objects. Subscribers must
 * treat everything they receive as immutable.
 *
 * Known gaps, documented in docs/architecture/backend-split.md (slice 1A):
 * - The task store flattens a reasoning item's summary and content channels
 *   into one `detail`, so `appendReasoningText` always reports `"content"`.
 * - `expiredApprovals` have no `EngineApproval` shape and are not streamed.
 * - `turn.started` needs the thread's provider, which the task store does not
 *   hold. It is taken from `providerOf` (the registry source) and the event is
 *   skipped when the provider is unknown. Origin is not attributable from the
 *   store either; `originOf` defaults to `"workflow"` for workflow-owned
 *   threads and `"system"` otherwise.
 */
import type { Activity, ChatMessage, PendingApproval, Provider } from "../../types";
import {
  drainTaskDeltas,
  estimateTranscriptBytes,
  isAssistantOutputActive,
  pinTaskTranscript,
  useTaskStore,
  type QueuedTurn,
  type ThreadTaskState,
} from "../taskStore";
import { durationForTurn } from "../turnDurations";
import type {
  EngineApproval,
  EngineCursor,
  EngineEvent,
  EngineEventEnvelope,
  EngineOrigin,
  EngineQueuedTurn,
  EngineStreamKey,
  EngineSubscribeResult,
  EngineThreadFrame,
  EngineThreadState,
  ThreadFrameEvent,
  TurnLifecycleEvent,
} from "./protocol";

/** Mirrors the native remote timeline ring. */
export const THREAD_RING_MAX_FRAMES = 512;
export const THREAD_RING_MAX_BYTES = 8 * 1024 * 1024;
/** Same ceiling as concurrent remote publishers; each stream pins a transcript. */
export const MAX_THREAD_STREAMS = 64;

// ---------------------------------------------------------------------------
// Bounded sequenced ring
// ---------------------------------------------------------------------------

export interface EventRing {
  readonly stream: EngineStreamKey;
  readonly epoch: string;
  /** Sequence of the newest envelope; 0 before the first. */
  readonly seq: number;
  /** Retained envelopes and their estimated bytes, for diagnostics. */
  readonly size: { frames: number; bytes: number };
  push(event: EngineEvent, bytes: number, at?: number): EngineEventEnvelope;
  /**
   * Envelopes after `afterSeq`, or `null` when they are no longer all retained
   * (or `afterSeq` is ahead of the stream), in which case the caller needs a
   * snapshot instead.
   */
  since(afterSeq: number): EngineEventEnvelope[] | null;
}

export function createEventRing(
  stream: EngineStreamKey,
  limits: { maxFrames?: number; maxBytes?: number; epoch?: string } = {},
): EventRing {
  const maxFrames = Math.max(1, limits.maxFrames ?? THREAD_RING_MAX_FRAMES);
  const maxBytes = Math.max(1, limits.maxBytes ?? THREAD_RING_MAX_BYTES);
  const epoch = limits.epoch ?? crypto.randomUUID();
  const entries: { envelope: EngineEventEnvelope; bytes: number }[] = [];
  let seq = 0;
  let bytes = 0;
  return {
    stream,
    epoch,
    get seq() { return seq; },
    get size() { return { frames: entries.length, bytes }; },
    push(event, eventBytes, at = Date.now()) {
      seq += 1;
      const envelope: EngineEventEnvelope = { stream, epoch, seq, at, event };
      entries.push({ envelope, bytes: eventBytes });
      bytes += eventBytes;
      // Always keep the newest envelope, even when it alone exceeds the budget.
      while (entries.length > maxFrames || (bytes > maxBytes && entries.length > 1)) bytes -= entries.shift()!.bytes;
      return envelope;
    },
    since(afterSeq) {
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq > seq) return null;
      if (afterSeq === seq) return [];
      const oldest = entries[0]?.envelope.seq;
      if (oldest === undefined || afterSeq + 1 < oldest) return null;
      return entries.slice(afterSeq + 1 - oldest).map((entry) => entry.envelope);
    },
  };
}

// ---------------------------------------------------------------------------
// Projection: task store -> engine shapes
// ---------------------------------------------------------------------------

export function projectThreadState(task: ThreadTaskState | undefined): EngineThreadState {
  const startedAt = task?.workingStartedAt;
  return {
    status: task?.status ?? "idle",
    // A thread the store does not hold yet (or any more) is not confidently idle.
    availability: task ? "ready" : "recovering",
    activeTurnId: task?.activeTurnId ?? null,
    assistantOutputActive: isAssistantOutputActive(task),
    workingStartedAt: typeof startedAt === "number" && Number.isFinite(startedAt) ? startedAt : null,
    error: task?.error ?? null,
  };
}

/** Same method table as the remote projection, without its summaries. */
export function approvalKind(approval: PendingApproval): EngineApproval["kind"] {
  switch (approval.method) {
    case "item/tool/requestUserInput": case "cursor/ask_question": return "question";
    case "claude/can_use_tool": return approval.params.tool_name === "AskUserQuestion" ? "question" : "permissions";
    case "execCommandApproval": case "item/commandExecution/requestApproval": return "command";
    case "applyPatchApproval": case "item/fileChange/requestApproval": return "file";
    case "item/permissions/requestApproval": case "cursor/request_permission": return "permissions";
    case "openkiwi/subagents/change": return "settings";
    default: return "other";
  }
}

// Cached by source identity so an unchanged approval or queue entry projects to
// the same object every time, which keeps both diffing and replicas by-reference.
const approvalProjections = new WeakMap<PendingApproval, EngineApproval>();
const queuedProjections = new WeakMap<QueuedTurn, EngineQueuedTurn>();
const approvalListProjections = new WeakMap<readonly PendingApproval[], EngineApproval[]>();
const queuedListProjections = new WeakMap<readonly QueuedTurn[], EngineQueuedTurn[]>();
const EMPTY_APPROVALS: EngineApproval[] = [];
const EMPTY_QUEUE: EngineQueuedTurn[] = [];
const EMPTY_MESSAGES: ChatMessage[] = [];
const EMPTY_ACTIVITIES: Activity[] = [];

export function projectApproval(approval: PendingApproval): EngineApproval {
  let projected = approvalProjections.get(approval);
  if (!projected) {
    projected = { id: approval.id, threadId: approval.threadId, kind: approvalKind(approval), method: approval.method,
      params: approval.params, receivedAt: approval.receivedAt };
    approvalProjections.set(approval, projected);
  }
  return projected;
}

export function projectApprovals(task: ThreadTaskState | undefined): EngineApproval[] {
  const approvals = task?.approvals;
  if (!approvals?.length) return EMPTY_APPROVALS;
  let projected = approvalListProjections.get(approvals);
  if (!projected) {
    projected = approvals.map(projectApproval);
    approvalListProjections.set(approvals, projected);
  }
  return projected;
}

export function projectQueuedTurn(turn: QueuedTurn): EngineQueuedTurn {
  let projected = queuedProjections.get(turn);
  if (!projected) {
    projected = { id: turn.id, text: turn.text, status: turn.status, createdAt: turn.createdAt,
      ...(turn.deliverAt !== undefined ? { deliverAt: turn.deliverAt } : {}),
      attachmentNames: turn.attachments.map((attachment) => attachment.name),
      ...(turn.error !== undefined ? { error: turn.error } : {}) };
    queuedProjections.set(turn, projected);
  }
  return projected;
}

export function projectQueuedTurns(task: ThreadTaskState | undefined): EngineQueuedTurn[] {
  const queued = task?.queuedTurns;
  if (!queued?.length) return EMPTY_QUEUE;
  let projected = queuedListProjections.get(queued);
  if (!projected) {
    projected = queued.map(projectQueuedTurn);
    queuedListProjections.set(queued, projected);
  }
  return projected;
}

type Page = NonNullable<EngineThreadFrame["history"]>;
const noPage: Page = { hasMore: false };
const pages = new WeakMap<ThreadTaskState["history"], Page>();

// A new history object marks a hydration boundary even when it has the
// same cursor. Preserve that distinction across first paint and subscription.
export function projectHistory(task: ThreadTaskState | undefined, includePaging = false): Page {
  const history = task?.history;
  if (!history) return noPage;
  const cached = includePaging && pages.get(history);
  if (cached) return cached;
  const page: Page = { hasMore: history.hasMore };
  if (history.nextCursor) page.cursor = history.nextCursor;
  if (includePaging) {
    page.loading = history.loading;
    page.paginated = history.paginated;
    pages.set(history, page);
  }
  return page;
}

export function projectMessages(task: ThreadTaskState | undefined): ChatMessage[] { return task?.messages ?? EMPTY_MESSAGES; }
export function projectActivities(task: ThreadTaskState | undefined): Activity[] { return task?.activities ?? EMPTY_ACTIVITIES; }

/** Full `thread.snapshot` event for a task (or for an absent one). */
export function threadSnapshotEvent(threadId: string, task: ThreadTaskState | undefined, includePaging = false): Extract<ThreadFrameEvent, { type: "thread.snapshot" }> {
  return { type: "thread.snapshot", threadId, frame: {
    ...projectThreadState(task),
    reset: { messages: projectMessages(task), activities: projectActivities(task) },
    approvals: projectApprovals(task),
    queuedTurns: projectQueuedTurns(task),
    history: projectHistory(task, includePaging),
  } };
}

/** Side-effect-free first paint. Only subscribing can pin a transcript or flush deltas. */
export function peekThreadTimeline(threadId: string) {
  const task = useTaskStore.getState().tasks[threadId];
  return { messages: projectMessages(task), activities: projectActivities(task), activeTurnId: task?.activeTurnId ?? null, history: projectHistory(task, true) };
}

// ---------------------------------------------------------------------------
// Reference diff
// ---------------------------------------------------------------------------

type Rows<T> = readonly T[];
interface RowDiff<T> { removed: string[]; upserts: T[]; appends: { id: string; text: string }[] }

/** Own keys other than `field` hold identical values (missing == undefined). */
function sameExcept(previous: object, next: object, field: string): boolean {
  const a = previous as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  for (const key in b) if (key !== field && !Object.is(a[key], b[key])) return false;
  for (const key in a) if (key !== field && !(key in b) && a[key] !== undefined) return false;
  return true;
}

function messageAppend(previous: ChatMessage, next: ChatMessage): string | null {
  if (next.text.length <= previous.text.length || !next.text.startsWith(previous.text)) return null;
  return sameExcept(previous, next, "text") ? next.text.slice(previous.text.length) : null;
}

function reasoningAppend(previous: Activity, next: Activity): string | null {
  if (previous.kind !== "reasoning" || next.kind !== "reasoning" || typeof next.detail !== "string") return null;
  const before = previous.detail ?? "";
  if (next.detail.length <= before.length || !next.detail.startsWith(before)) return null;
  return sameExcept(previous, next, "detail") ? next.detail.slice(before.length) : null;
}

/**
 * Diff two immutable row arrays by identity. Returns `null` when nothing
 * changed and `"reset"` when the change is not expressible as removals plus
 * in-place updates plus rows appended at the end (an insertion, a reorder,
 * a duplicate id). The common streaming case — same ids at the same indices,
 * maybe with new rows at the end — never allocates a lookup map.
 */
function diffRows<T extends { id: string }>(previous: Rows<T>, next: Rows<T>, append: (previous: T, next: T) => string | null): RowDiff<T> | "reset" | null {
  if (previous === next) return null;
  const diff: RowDiff<T> = { removed: [], upserts: [], appends: [] };
  const changed = (old: T, row: T) => {
    if (old === row) return;
    const text = append(old, row);
    if (text !== null) diff.appends.push({ id: row.id, text });
    else diff.upserts.push(row);
  };
  let aligned = next.length >= previous.length;
  for (let index = 0; aligned && index < previous.length; index += 1) if (previous[index].id !== next[index].id) aligned = false;
  if (aligned) {
    for (let index = 0; index < previous.length; index += 1) changed(previous[index], next[index]);
    for (let index = previous.length; index < next.length; index += 1) diff.upserts.push(next[index]);
  } else {
    const nextIndex = new Map<string, number>();
    for (let index = 0; index < next.length; index += 1) {
      if (nextIndex.has(next[index].id)) return "reset";
      nextIndex.set(next[index].id, index);
    }
    // Survivors must keep their relative order and form a prefix of `next`.
    let expected = 0;
    for (const old of previous) {
      const index = nextIndex.get(old.id);
      if (index === undefined) { diff.removed.push(old.id); continue; }
      if (index !== expected) return "reset";
      expected += 1;
      changed(old, next[index]);
    }
    for (let index = expected; index < next.length; index += 1) diff.upserts.push(next[index]);
  }
  return diff.removed.length || diff.upserts.length || diff.appends.length ? diff : null;
}

export interface ThreadTaskDiff {
  frame: EngineThreadFrame | null;
  lifecycle: TurnLifecycleEvent[];
}

function sameState(a: EngineThreadState, b: EngineThreadState): boolean {
  return a.status === b.status && a.availability === b.availability && a.activeTurnId === b.activeTurnId
    && a.assistantOutputActive === b.assistantOutputActive && a.workingStartedAt === b.workingStartedAt && a.error === b.error;
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

function completedStatus(task: ThreadTaskState): "completed" | "interrupted" | "failed" {
  if (task.lastCompletedTurnStatus === "interrupted") return "interrupted";
  if (task.lastCompletedTurnStatus === "error") return "failed";
  return "completed";
}

export interface LifecycleResolvers {
  providerOf?: (threadId: string) => Provider | undefined;
  originOf?: (threadId: string) => EngineOrigin["kind"];
}

/**
 * Frame and lifecycle markers that take a replica of `previous` to `next`.
 * Pure apart from the identity caches above; exported for tests and for the
 * self-check.
 */
export function diffThreadTask(
  threadId: string,
  previous: ThreadTaskState | undefined,
  next: ThreadTaskState | undefined,
  options: ThreadStreamsOptions = {},
): ThreadTaskDiff {
  if (previous === next) return { frame: null, lifecycle: [] };
  const state = projectThreadState(next);
  const frame: EngineThreadFrame = { ...state };
  let changed = !sameState(projectThreadState(previous), state);
  // In one JS heap a reset is just two immutable references. Preserve the
  // exact desktop row identities without walking or copying a long transcript
  // on every text flush. Transport streams still produce compact deltas.
  const share = options.shareTranscript && (previous?.messages !== next?.messages || previous?.activities !== next?.activities);
  const messages = share ? "reset" : diffRows(projectMessages(previous), projectMessages(next), messageAppend);
  const activities = share ? "reset" : diffRows(projectActivities(previous), projectActivities(next), reasoningAppend);
  if (messages === "reset" || activities === "reset") {
    frame.reset = { messages: projectMessages(next), activities: projectActivities(next) };
    changed = true;
  } else {
    if (messages) {
      if (messages.removed.length) frame.removeMessageIds = messages.removed;
      if (messages.upserts.length) frame.upsertMessages = messages.upserts;
      if (messages.appends.length) frame.appendMessageText = messages.appends;
      changed = true;
    }
    if (activities) {
      if (activities.removed.length) frame.removeActivityIds = activities.removed;
      if (activities.upserts.length) frame.upsertActivities = activities.upserts;
      if (activities.appends.length) frame.appendReasoningText = activities.appends.map((entry) => ({ ...entry, source: "content" as const }));
      changed = true;
    }
  }
  const approvals = projectApprovals(next);
  if (!sameList(projectApprovals(previous), approvals)) { frame.approvals = approvals; changed = true; }
  const queuedTurns = projectQueuedTurns(next);
  if (!sameList(projectQueuedTurns(previous), queuedTurns)) { frame.queuedTurns = queuedTurns; changed = true; }
  if (previous?.history !== next?.history) {
    const before = projectHistory(previous);
    const after = projectHistory(next, options.shareTranscript);
    if (options.shareTranscript || before.hasMore !== after.hasMore || before.cursor !== after.cursor) { frame.history = after; changed = true; }
  }

  const lifecycle: TurnLifecycleEvent[] = [];
  if (next?.lastCompletedTurnId && next.lastCompletedTurnId !== previous?.lastCompletedTurnId) {
    const durationMs = durationForTurn(threadId, next.lastCompletedTurnId);
    lifecycle.push({ type: "turn.completed", threadId, turnId: next.lastCompletedTurnId, status: completedStatus(next),
      ...(durationMs !== undefined ? { durationMs } : {}) });
  }
  if (next?.activeTurnId && next.activeTurnId !== previous?.activeTurnId) {
    const provider = options.providerOf?.(threadId);
    if (provider) lifecycle.push({ type: "turn.started", threadId, turnId: next.activeTurnId, provider,
      origin: options.originOf?.(threadId) ?? defaultOrigin(threadId) });
  }
  return { frame: changed ? frame : null, lifecycle };
}

function defaultOrigin(threadId: string): EngineOrigin["kind"] {
  return useTaskStore.getState().workflowOwners[threadId] ? "workflow" : "system";
}

// ---------------------------------------------------------------------------
// Size estimates (no serialization of transcript rows)
// ---------------------------------------------------------------------------

const ENVELOPE_BYTES = 256;
const textBytes = (value: string | undefined) => (value?.length ?? 0) * 2;

/** Conservative heap estimate of an event, used for ring budgets and frame-size checks. */
export function estimateEventBytes(event: EngineEvent): number {
  if (event.type !== "thread.frame" && event.type !== "thread.snapshot") return ENVELOPE_BYTES;
  const frame: EngineThreadFrame = event.frame;
  let bytes = ENVELOPE_BYTES + textBytes(frame.error ?? undefined) + textBytes(frame.activeTurnId ?? undefined);
  if (frame.reset) bytes += estimateTranscriptBytes(frame.reset.messages, frame.reset.activities);
  if (frame.upsertMessages || frame.upsertActivities) bytes += estimateTranscriptBytes(frame.upsertMessages ?? [], frame.upsertActivities ?? []);
  for (const entry of frame.appendMessageText ?? []) bytes += 32 + textBytes(entry.id) + textBytes(entry.text);
  for (const entry of frame.appendReasoningText ?? []) bytes += 48 + textBytes(entry.id) + textBytes(entry.text);
  for (const id of frame.removeMessageIds ?? []) bytes += 16 + textBytes(id);
  for (const id of frame.removeActivityIds ?? []) bytes += 16 + textBytes(id);
  // Approvals are rare and small next to transcripts; params are provider JSON.
  for (const approval of frame.approvals ?? []) bytes += 128 + textBytes(approval.method) + textBytes(safeJson(approval.params));
  for (const turn of frame.queuedTurns ?? []) bytes += 128 + textBytes(turn.text) + turn.attachmentNames.reduce((total, name) => total + 16 + textBytes(name), 0);
  if (frame.history) bytes += 32 + textBytes(frame.history.cursor);
  return bytes;
}

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? ""; } catch { return ""; }
}

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

export class EngineStreamError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EngineStreamError";
    this.code = code;
  }
}

export interface ThreadStreamsOptions extends LifecycleResolvers {
  ringFrames?: number;
  ringBytes?: number;
  maxStreams?: number;
  /** In-process only. Share transcript arrays and retain just the latest envelope. */
  shareTranscript?: boolean;
}

export interface ThreadStreamSubscription {
  result: EngineSubscribeResult;
  unsubscribe: () => void;
}

export interface ThreadStreams {
  /**
   * Synchronous: drain buffered deltas, publish any pending diff, then return
   * a snapshot or replay at a stated `seq`. The listener sees every envelope
   * after that `seq`, delivered synchronously from task store updates.
   */
  subscribe(threadId: string, after: { epoch: string; seq: number } | undefined, onEvent: (envelope: EngineEventEnvelope) => void): ThreadStreamSubscription;
  /** Current position of a live stream, or `null` when nobody subscribes to it. */
  cursor(threadId: string): EngineCursor | null;
  /** Threads that currently have a live stream. */
  threadIds(): string[];
  dispose(): void;
}

interface ThreadStream {
  threadId: string;
  ring: EventRing;
  /** `undefined` until the first capture: the task object frames are diffed from. */
  baseline: { task: ThreadTaskState | undefined } | undefined;
  listeners: Set<(envelope: EngineEventEnvelope) => void>;
  release: () => void;
}

export function createThreadStreams(options: ThreadStreamsOptions = {}): ThreadStreams {
  const streams = new Map<string, ThreadStream>();
  const maxStreams = options.maxStreams ?? MAX_THREAD_STREAMS;
  let stopListening: (() => void) | null = null;
  let running = false;
  let again = false;

  const emit = (stream: ThreadStream, event: EngineEvent) => {
    // A single shared envelope needs no byte eviction or transcript traversal.
    const envelope = stream.ring.push(event, options.shareTranscript ? ENVELOPE_BYTES : estimateEventBytes(event));
    for (const listener of [...stream.listeners]) {
      try { listener(envelope); } catch (error) { console.error("Engine thread stream listener failed", error); }
    }
  };

  const step = (stream: ThreadStream) => {
    if (!stream.baseline) return;
    const task = useTaskStore.getState().tasks[stream.threadId];
    const previous = stream.baseline.task;
    if (task === previous) return;
    // Advance before emitting so a listener that writes to the store re-enters
    // against the new baseline instead of re-diffing the same change.
    stream.baseline = { task };
    const { frame, lifecycle } = diffThreadTask(stream.threadId, previous, task, options);
    if (frame) emit(stream, { type: "thread.frame", threadId: stream.threadId, frame });
    for (const event of lifecycle) emit(stream, event);
  };

  // Always reads the latest store state rather than the listener's argument,
  // so nested store updates from another listener can never be applied out of
  // order.
  const onStoreChange = () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        for (const stream of streams.values()) step(stream);
      } while (again);
    } finally {
      running = false;
    }
  };

  const retire = (stream: ThreadStream) => {
    if (streams.get(stream.threadId) !== stream) return;
    streams.delete(stream.threadId);
    stream.release();
    if (streams.size === 0 && stopListening) { stopListening(); stopListening = null; }
  };

  return {
    subscribe(threadId, after, onEvent) {
      let stream = streams.get(threadId);
      if (!stream) {
        if (streams.size >= maxStreams) throw new EngineStreamError("busy", "Too many conversations are open on the engine stream. Close another one first.");
        stream = { threadId, ring: createEventRing(`thread:${threadId}`, { maxFrames: options.shareTranscript ? 1 : options.ringFrames, maxBytes: options.ringBytes }),
          baseline: undefined, listeners: new Set(), release: pinTaskTranscript(threadId) };
        streams.set(threadId, stream);
        if (!stopListening) stopListening = useTaskStore.subscribe(onStoreChange);
      }
      // No awaits from here on: drain -> publish pending diff -> snapshot at seq S -> register.
      drainTaskDeltas();
      if (stream.baseline) step(stream);
      else stream.baseline = { task: useTaskStore.getState().tasks[threadId] };
      const ring = stream.ring;
      const replay = after && after.epoch === ring.epoch ? ring.since(after.seq) : null;
      const result: EngineSubscribeResult = replay
        ? { epoch: ring.epoch, seq: ring.seq, replay }
        : { epoch: ring.epoch, seq: ring.seq, snapshot: threadSnapshotEvent(threadId, stream.baseline.task, options.shareTranscript) };
      const owned = stream;
      const listener = (envelope: EngineEventEnvelope) => onEvent(envelope);
      owned.listeners.add(listener);
      let active = true;
      return {
        result,
        unsubscribe: () => {
          if (!active) return;
          active = false;
          owned.listeners.delete(listener);
          if (owned.listeners.size === 0) retire(owned);
        },
      };
    },
    cursor(threadId) {
      const stream = streams.get(threadId);
      return stream ? { stream: stream.ring.stream, epoch: stream.ring.epoch, seq: stream.ring.seq } : null;
    },
    threadIds: () => [...streams.keys()],
    dispose() {
      for (const stream of [...streams.values()]) { stream.listeners.clear(); retire(stream); }
    },
  };
}
