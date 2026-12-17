import { displayedUserMessage, reconcileUserMessages, userEchoIndex } from "./userMessageEcho";
import { forgetCursorTurnOwnership, resetCursorTurnOwnershipForTests } from "./cursorTurnOwnership";
import { validSkillReferences } from "./skillReferences";
import { estimateSkillDependencyBytes, sanitizeMessageSkillDependencies } from "./skillDependencies";
import { estimateSkillUsageBytes, sanitizeSkillUsage, validSkillUsage } from "./skillUsage";
import { restoreQuestionRequests } from "./agentQuestionRecords";
import { create } from "zustand";
import type { Activity, ChatMessage, PendingApproval, Provider, Turn } from "../types";
import type { AgentRecord, TokenUsageView } from "../components/StudioDock";
import type { AttachmentRecord } from "../components/StudioDock";
import { EMPTY_REVIEW_DIFF, type ReviewDiff } from "./gitDiff";
import { isActiveAgentRecord } from "./subAgentActivity";
import { durationForTurn, recordTurnDuration } from "./turnDurations";
import { recordCumulativeUsage, recordUsageDelta, resetUsageLedgerCache, usageForThread, USAGE_HISTORY_KEY, USAGE_LEDGER_KEY } from "./usageLedger";
import { isRemoteStateFenced, loadStored, removeStoredValue, storeValue } from "./storage";
import { parentRunAtRunStart, sanitizeStoredParentRuns, type ParentRun } from "./parentRun";
import { restoredRemoteProvenance, type RemoteExecutionProvenance } from "./remote/host/provenance";
import { isLiveRemoteEngineOwner } from "./remote/host/engineOwners";
import { EMPTY_THREAD_HISTORY, type ThreadHistoryState } from "./threadHistory";
import { beginRuntimePerformanceTurn, bindRuntimePerformanceTurn, completeRuntimePerformanceTurn, recordStreamingDelta, recordStreamingFlush, resetRuntimePerformanceDiagnostics } from "./runtimePerformanceBridge";

export type TaskStatus = "idle" | "starting" | "running" | "completed" | "interrupted" | "error";

export interface WorkflowThreadOwner {
  workflowId: string;
  runId: string;
}

export type QueuedTurnStatus = "queued" | "sending" | "failed";

/** No prompts or credentials here: only durable delivery identity/disposition. */
export interface RemoteQueuedDelivery {
  provenance?: RemoteExecutionProvenance;
  ownerHandle?: string;
  device: string; opId: string; opSeq: number; workspaceId: string;
  attemptId: string; messageId: string;
  disposition: "queued" | "dispatched" | "accepted" | "rejected" | "uncertain";
  needsRecovery?: boolean;
  attachmentIds?: string[];
  errorCode?: string;
}

function restoredRemoteDelivery(value: unknown, id: string, adoptLive = false): RemoteQueuedDelivery {
  const entry = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const text = (key: string) => typeof entry[key] === "string" && (entry[key] as string).trim().length > 0 && (entry[key] as string).length <= 256 ? entry[key] as string : "invalid";
  const provenance = restoredRemoteProvenance(entry.provenance);
  const valid = (entry.provenance === undefined || Boolean(provenance)) && (entry.ownerHandle === undefined || adoptLive && typeof entry.ownerHandle === "string" && isLiveRemoteEngineOwner(entry.ownerHandle)) && ["device", "opId", "workspaceId", "attemptId", "messageId"].every((key) => text(key) !== "invalid")
    && typeof entry.opSeq === "number" && Number.isSafeInteger(entry.opSeq) && entry.opSeq > 0;
  const disposition = valid && entry.disposition === "queued" ? "queued"
    : valid && entry.disposition === "rejected" ? "rejected"
    : valid && entry.disposition === "accepted" ? "accepted" : "uncertain";
  return { device: text("device"), opId: text("opId"), opSeq: valid ? entry.opSeq as number : 0,
    workspaceId: text("workspaceId"), attemptId: text("attemptId"), messageId: valid ? text("messageId") : id,
    disposition, needsRecovery: true, ...(Array.isArray(entry.attachmentIds) && entry.attachmentIds.length <= 20 && entry.attachmentIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256) ? { attachmentIds: entry.attachmentIds as string[] } : {}),
    ...(provenance ? { provenance } : {}),
    ...(adoptLive && typeof entry.ownerHandle === "string" && isLiveRemoteEngineOwner(entry.ownerHandle) ? { ownerHandle: entry.ownerHandle } : {}),
    ...(typeof entry.errorCode === "string" ? { errorCode: entry.errorCode.slice(0, 64) } : {}) };
}

export interface LocalQueueTarget {
  workspaceId: string;
  workspacePath: string;
  executionPath: string;
  provider: Provider;
}

export interface LocalQueueRecovery {
  version: 1;
  /** Only this turn's successful completion may advance the restored FIFO. */
  afterTurnId: string;
  /** Binds the request, execution settings and account without storing identity or credentials. */
  digest: string;
}

function restoredQueueRecovery(value: unknown): LocalQueueRecovery | null {
  if (!value || typeof value !== "object") return null;
  const { version, afterTurnId, digest } = value as Record<string, unknown>;
  return version === 1 && typeof afterTurnId === "string" && afterTurnId.trim() && afterTurnId.length <= 512
    && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest) ? { version, afterTurnId, digest } : null;
}

function restoredLocalTarget(value: unknown): LocalQueueTarget | null {
  if (!value || typeof value !== "object") return null;
  const { workspaceId, workspacePath, executionPath, provider } = value as Record<string, unknown>;
  if (typeof workspaceId !== "string" || !workspaceId.trim()
    || typeof workspacePath !== "string" || !workspacePath.trim()
    || typeof executionPath !== "string" || !executionPath.trim()
    || (provider !== "openai" && provider !== "claude" && provider !== "cursor"
      && provider !== "openrouter" && provider !== "lmstudio" && provider !== "openai_custom")) return null;
  return { workspaceId, workspacePath, executionPath, provider };
}

export interface QueuedTurn {
  localRecovery?: LocalQueueRecovery;
  /** Undefined on older queues. Null means damaged evidence, never a legacy row. */
  localTarget?: LocalQueueTarget | null;
  remoteAdmissionPending?: boolean;
  remoteEdit?: { handle: string; device: string; generation: number; expiresAt: number };
  id: string;
  threadId: string;
  text: string;
  attachments: AttachmentRecord[];
  createdAt: number;
  status: QueuedTurnStatus;
  error?: string;
  remoteDelivery?: RemoteQueuedDelivery;
  /** Hold delivery until the user saves or cancels the inline editor. */
  editing?: boolean;
  /** Literal prompts (such as generated reviews) must not expand @skill mentions after restore. */
  resolveSkillMentions?: false;
  /** Only this user-authored text may invoke skills inside a formatted prompt. */
  skillInvocationText?: string;
  /**
   * Timed prompt: epoch ms chosen by the user. The entry is not part of the
   * FIFO until the local clock releases it (see `timedPrompts.ts`).
   */
  deliverAt?: number;
  /** When a timed prompt joined the FIFO; absent while it is still pending. */
  releasedAt?: number;
  /** Its time passed without a continuously awake release; never sent unless the user asks. */
  missedAt?: number;
}

const QUEUED_TURNS_KEY = "kiwi.queuedTurns";
const PARENT_RUNS_KEY = "kiwi.parentRuns";

/**
 * Rebuild the durable queue from storage. Anything that cannot be delivered
 * verbatim is dropped or normalised here rather than at delivery time: a
 * half-written record must never turn into a model turn with a missing prompt
 * or a bogus attachment path.
 */
export function sanitizeStoredQueuedTurns(stored: unknown, adoptLive = false): Record<string, QueuedTurn[]> {
  if (!stored || typeof stored !== "object") return {};
  const result: Record<string, QueuedTurn[]> = {};
  const seenIds = new Set<string>();
  for (const [threadId, entries] of Object.entries(stored as Record<string, unknown>)) {
    if (!threadId.trim() || !Array.isArray(entries)) continue;
    const queuedTurns: QueuedTurn[] = [];
    for (const candidate of entries) {
      if (!candidate || typeof candidate !== "object") continue;
      const entry = candidate as Record<string, unknown>;
      if (typeof entry.id !== "string" || !entry.id.trim() || seenIds.has(entry.id)) continue;
      if (typeof entry.text !== "string" || !entry.text.trim()) continue;
      // A damaged schedule must never degrade into an immediate prompt.
      if ((entry.deliverAt !== undefined || entry.releasedAt !== undefined || entry.missedAt !== undefined)
        && !validEpoch(entry.deliverAt)) continue;
      seenIds.add(entry.id);
      const attachments: AttachmentRecord[] = Array.isArray(entry.attachments)
        ? entry.attachments.flatMap((candidateAttachment) => {
            if (!candidateAttachment || typeof candidateAttachment !== "object") return [];
            const attachment = candidateAttachment as Record<string, unknown>;
            if (typeof attachment.path !== "string" || !attachment.path.trim()) return [];
            if (typeof attachment.name !== "string" || !attachment.name.trim()) return [];
            if (attachment.kind !== "file" && attachment.kind !== "image") return [];
            return [{ path: attachment.path, name: attachment.name, kind: attachment.kind }];
          })
        : [];
      // A renderer can close after the provider accepts a local write and
      // before the row is removed. Only a fresh user action may retry it.
      // Live adoption during a remote state update keeps its existing owner.
      const interrupted = !Object.hasOwn(entry, "remoteDelivery") && entry.status === "sending";
      const localTarget = !Object.hasOwn(entry, "remoteDelivery") && Object.hasOwn(entry, "localTarget")
        ? restoredLocalTarget(entry.localTarget) : undefined;
      const localRecovery = !Object.hasOwn(entry, "remoteDelivery") && Object.hasOwn(entry, "localRecovery")
        ? (localTarget ? restoredQueueRecovery(entry.localRecovery) : null) : undefined;
      const invalidRecovery = localRecovery === null || (localRecovery !== undefined
        && entry.status !== "queued" && entry.status !== "sending" && entry.status !== "failed");
      queuedTurns.push({
        id: entry.id,
        threadId,
        text: entry.text,
        attachments,
        createdAt: typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
        ...(localTarget !== undefined ? { localTarget } : {}),
        ...(localRecovery ? { localRecovery } : {}),
        status: interrupted || invalidRecovery || localTarget === null || entry.status === "failed" ||
          (Object.hasOwn(entry, "remoteDelivery") && restoredRemoteDelivery(entry.remoteDelivery, entry.id, adoptLive).disposition !== "queued")
          ? "failed" : "queued",
        ...(Object.hasOwn(entry, "remoteDelivery") ? { remoteDelivery: restoredRemoteDelivery(entry.remoteDelivery, entry.id, adoptLive) } : {}),
        ...(entry.editing === true && !entry.remoteEdit && !entry.remoteAdmissionPending ? { editing: true } : {}),
        ...(entry.resolveSkillMentions === false ? { resolveSkillMentions: false as const } : {}),
        ...(typeof entry.skillInvocationText === "string" ? { skillInvocationText: entry.skillInvocationText } : {}),
        ...(localTarget === null ? { error: "The saved destination is incomplete. Remove this message and queue it again." }
          : interrupted ? { error: "Delivery was interrupted. Check the conversation before retrying to avoid sending this message twice." }
          : invalidRecovery ? { error: "The saved queue information is incomplete. Review the message before retrying." }
          : typeof entry.error === "string" && entry.error ? { error: entry.error } : {}),
        ...timedFields(entry),
      });
    }
    if (queuedTurns.length) result[threadId] = queuedTurns;
  }
  return result;
}

/** Largest instant a JavaScript Date can represent. */
const MAX_DATE_MS = 8.64e15;

function validEpoch(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_DATE_MS;
}

/** A restored release has no confirmed delivery receipt. Require approval. */
function timedFields(entry: Record<string, unknown>): Pick<QueuedTurn, "deliverAt" | "releasedAt" | "missedAt"> {
  if (!validEpoch(entry.deliverAt)) return {};
  return {
    deliverAt: entry.deliverAt,
    ...(validEpoch(entry.releasedAt) || entry.status === "sending"
      ? { missedAt: Date.now() }
      : validEpoch(entry.missedAt) ? { missedAt: entry.missedAt } : {}),
  };
}

function loadQueuedTurns(): Record<string, QueuedTurn[]> {
  return sanitizeStoredQueuedTurns(loadStored<Record<string, QueuedTurn[]>>(QUEUED_TURNS_KEY, {}));
}

let queuedTurnsCache = loadQueuedTurns();

/** Adopt one already-committed retirement without a blind whole-map write. */
export function adoptRemoteParentDismissal(threadId: string, expectedRunId: string): void {
  if (useTaskStore.getState().parentRuns[threadId]?.id !== expectedRunId) return;
  parentRunStopEpochs.set(threadId, parentRunStopEpoch(threadId) + 1);
  parentRunRetirements.set(threadId, "dismiss");
  try { useTaskStore.setState((state) => {
    if (state.parentRuns[threadId]?.id !== expectedRunId) return state;
    const parentRuns = { ...state.parentRuns }; delete parentRuns[threadId]; return { parentRuns };
  }); } finally { parentRunRetirements.delete(threadId); }
}
/** Native thread deletion already committed queue/parent bookkeeping. Drop only
 * resident state and streaming routes; removeTask would issue blind saves. */
export function adoptRemoteThreadRemoval(threadId: string): void {
  const run = useTaskStore.getState().parentRuns[threadId];
  if (run) adoptRemoteParentDismissal(threadId, run.id);
  forgetCursorTurnOwnership(threadId);
  pendingDeltas.delete(threadId);
  localDeltaRowsWithoutHistory.delete(threadId);
  localTranscriptThreads.delete(threadId);
  locallyHydratedAssistantRows.delete(threadId);
  clearReasoningBuffers(threadId);
  useTaskStore.setState((state) => {
    const tasks = { ...state.tasks }, statuses = { ...state.statuses }, workflowOwners = { ...state.workflowOwners };
    delete tasks[threadId]; delete statuses[threadId]; delete workflowOwners[threadId];
    return { tasks, statuses, workflowOwners, activeThreadId: state.activeThreadId === threadId ? null : state.activeThreadId,
      approvalQueryToken: state.tasks[threadId]?.approvals.length ? {} : state.approvalQueryToken, queueRevision: state.queueRevision + 1 };
  });
}
export function storedQueuedTurnsForThread(threadId: string): readonly QueuedTurn[] { return queuedTurnsCache[threadId] ?? []; }
export function storedLocalQueueCandidates(): QueuedTurn[] {
  return Object.values(queuedTurnsCache).flat().filter((row) => row.localRecovery && row.localTarget
    && !row.remoteDelivery && row.status === "queued" && !row.editing && row.deliverAt === undefined);
}

/** Hashing is asynchronous. Neither a new editor nor a concurrent native
 * commit may have its queue replaced by the row that started the hash. */
export function recordLocalQueueRecovery(row: QueuedTurn, localRecovery: LocalQueueRecovery): void {
  const id = row.threadId;
  useTaskStore.setState((state) => {
    const task = state.tasks[id];
    if (!task || queuedTurnsCache[id] !== task.queuedTurns || !task.queuedTurns.includes(row)
      || row.status !== "queued" || row.remoteDelivery || row.editing || !row.localTarget
      || isRemoteStateFenced(QUEUED_TURNS_KEY)) return state;
    const queuedTurns = task.queuedTurns.map((entry) => entry === row ? { ...row, localRecovery } : entry);
    persistQueuedTurns(id, queuedTurns);
    return { queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [id]: { ...task, queuedTurns } } };
  });
}

/** Recovery can refuse a row before the conversation has a resident task. */
export function pauseLocalQueueRecovery(id: string, rows: readonly QueuedTurn[], error: string): void {
  if (!rows.length) return;
  const pending = new Set(rows);
  useTaskStore.setState((state) => {
    const entries = queuedTurnsCache[id];
    if (!entries || isRemoteStateFenced(QUEUED_TURNS_KEY)) return state;
    let changed = false;
    const queuedTurns = entries.map((entry) => {
      if (!pending.has(entry) || entry.status !== "queued" || entry.remoteDelivery || entry.editing) return entry;
      changed = true;
      return { ...entry, status: "failed" as const, error };
    });
    if (!changed) return state;
    persistQueuedTurns(id, queuedTurns);
    const task = state.tasks[id];
    return { queueRevision: state.queueRevision + 1,
      ...(task ? { tasks: { ...state.tasks, [id]: { ...task, queuedTurns } } } : {}) };
  });
}
export function storedRemoteQueuedTurns(): QueuedTurn[] {
  return Object.values(queuedTurnsCache).flat().filter((entry) => Boolean(entry.remoteDelivery));
}

function persistQueuedTurns(threadId: string, entries: QueuedTurn[]): void {
  if (isRemoteStateFenced(QUEUED_TURNS_KEY)) throw new Error("This queue is being changed remotely. Try again after the change settles.");
  if (entries.length) queuedTurnsCache = { ...queuedTurnsCache, [threadId]: entries };
  else {
    const next = { ...queuedTurnsCache };
    delete next[threadId];
    queuedTurnsCache = next;
  }
  storeValue(QUEUED_TURNS_KEY, queuedTurnsCache);
}
/** Already committed native rows: adopt without issuing another blind write. */
export function adoptRemoteQueuedTurns(value: unknown): void {
  const normalized = sanitizeStoredQueuedTurns(value, true);
  const raw = value && typeof value === "object" ? value as Record<string, QueuedTurn[]> : {};
  for (const [id, entries] of Object.entries(normalized)) for (const entry of entries) {
    const original = raw[id]?.find((row) => row.id === entry.id);
    if (!original) continue;
    if (original.remoteAdmissionPending) { entry.remoteAdmissionPending = true; entry.editing = true; }
    if (!entry.remoteDelivery && original.status === "sending") {
      // Only this session's live delivery can still own a sending marker.
      // A later native transaction may echo an interrupted startup row.
      const active = queuedTurnsCache[id]?.find((row) => row.id === entry.id && row.status === "sending");
      if (active) {
        entry.status = "sending";
        entry.error = undefined;
        entry.releasedAt = active.releasedAt;
        entry.missedAt = active.missedAt;
      }
    }
    if (original.remoteEdit && original.remoteEdit.expiresAt > Date.now()) { entry.remoteEdit = original.remoteEdit; entry.editing = true; }
  }
  queuedTurnsCache = normalized;
  useTaskStore.setState((state) => ({ queueRevision: state.queueRevision + 1,
    tasks: Object.fromEntries(Object.entries(state.tasks).map(([id, task]) => [id, { ...task, queuedTurns: normalized[id] ?? [] }])) }));
}
export function releaseRemoteQueueAdmission(threadId: string, id: string, attemptId: string): void {
  const entries = queuedTurnsCache[threadId];
  if (!entries) return;
  const next = entries.map((entry) => entry.id === id && entry.remoteDelivery?.attemptId === attemptId
    ? { ...entry, remoteAdmissionPending: undefined, editing: undefined, status: "queued" as const } : entry);
  persistQueuedTurns(threadId, next);
  useTaskStore.setState((state) => ({ queueRevision: state.queueRevision + 1,
    ...(state.tasks[threadId] ? { tasks: { ...state.tasks, [threadId]: { ...state.tasks[threadId], queuedTurns: next } } } : {}) }));
}
export function releaseRemoteQueueEdit(threadId: string, id: string, handle: string): void {
  const entries = queuedTurnsCache[threadId];
  if (!entries?.some((entry) => entry.id === id && entry.remoteEdit?.handle === handle)) return;
  const next = entries.map((entry) => entry.id === id && entry.remoteEdit?.handle === handle ? { ...entry, remoteEdit: undefined, editing: undefined } : entry);
  persistQueuedTurns(threadId, next);
  useTaskStore.setState((state) => ({ queueRevision: state.queueRevision + 1,
    ...(state.tasks[threadId] ? { tasks: { ...state.tasks, [threadId]: { ...state.tasks[threadId], queuedTurns: next } } } : {}) }));
}

function loadParentRuns(): Record<string, ParentRun> {
  return sanitizeStoredParentRuns(loadStored<unknown>(PARENT_RUNS_KEY, {}));
}

export interface RootTurnEnd {
  status: TaskStatus;
  completedTurnId?: string;
  agentRunId?: string;
}

/**
 * Child ownership lives in the sub-agent hook. The store calls this inside the
 * transaction that completes a turn, so every subscriber sees the new status
 * and the run's outcome together. It must only read and must not touch the store.
 */
export type RootTurnEndResolver = (run: ParentRun, end: RootTurnEnd) => ParentRun | null;
let rootTurnEndResolver: RootTurnEndResolver | null = null;

export function setRootTurnEndResolver(resolver: RootTurnEndResolver | null): void {
  rootTurnEndResolver = resolver;
}

/**
 * Whether a typed message keeps this paused run, from current child evidence.
 * Like the turn-end resolver it runs inside the store transaction, so the check
 * and the write cannot be separated by anything else. It must only read.
 */
export type PausedRunFollowUpResolver = (run: ParentRun) => boolean;
let pausedRunFollowUpResolver: PausedRunFollowUpResolver | null = null;

export function setPausedRunFollowUpResolver(resolver: PausedRunFollowUpResolver | null): void {
  pausedRunFollowUpResolver = resolver;
}

function withParentRun(runs: Record<string, ParentRun>, threadId: string, next: ParentRun | null | undefined): Record<string, ParentRun> {
  if ((next ?? undefined) === runs[threadId]) return runs;
  const updated = { ...runs };
  if (next) updated[threadId] = next;
  else delete updated[threadId];
  // Automatic delivery authority belongs only to this renderer session. Keep
  // the durable record useful for recovery without writing that authority.
  storeValue(PARENT_RUNS_KEY, Object.fromEntries(Object.entries(updated).map(([id, run]) => {
    const { autoResume: _autoResume, ...durable } = run;
    return [id, durable];
  })));
  return updated;
}

/** Increments whenever the user ends a run, so a slower failure cannot restore it. */
const parentRunStopEpochs = new Map<string, number>();

export function parentRunStopEpoch(threadId: string): number {
  return parentRunStopEpochs.get(threadId) ?? 0;
}

export type ParentRunRetirement = "stop" | "dont_continue" | "dismiss" | "conversation_removed";

/**
 * Why `stopParentRun` is ending a run, for the diagnostics subscriber that
 * observes the deletion. Held only for the duration of that store update.
 */
const parentRunRetirements = new Map<string, ParentRunRetirement>();

export function takeParentRunRetirement(threadId: string): ParentRunRetirement | undefined {
  const retirement = parentRunRetirements.get(threadId);
  parentRunRetirements.delete(threadId);
  return retirement;
}

/** Timed entries still waiting for their time, across loaded and restored threads. */
export function storedPendingTimedTurns(): QueuedTurn[] {
  const result: QueuedTurn[] = [];
  for (const entries of Object.values(queuedTurnsCache)) {
    for (const entry of entries) if (entry.deliverAt !== undefined && entry.releasedAt === undefined) result.push(entry);
  }
  return result;
}

export interface ThreadTaskState {
  expiredApprovals?: { id: string; summary: string }[];
  threadId: string;
  activeTurnId?: string;
  /**
   * The active turn has entered user-facing assistant output. This stays
   * latched after the last text delta so the item-completed/turn-completed
   * gap cannot briefly make steering available again. A genuinely new tool
   * or reasoning item clears it because the turn has returned to active work.
   */
  assistantOutputTurnId?: string;
  /** First optimistic entry waiting for the runtime to return its turn id. */
  pendingTurnStartOrder?: number;
  /** Wall-clock anchor for the sidebar's live "Working" duration. */
  workingStartedAt?: number;
  /** Captures elapsed time if an idle status arrives before turn/completed. */
  pendingTurnDurationMs?: number;
  lastCompletedTurnId?: string;
  lastCompletedTurnStatus?: TaskStatus;
  /** Native follow-up admitted, but the provider has not identified its turn. */
  pendingNativeActivationId?: string;
  /** Prior native turns cannot satisfy a newer activation's cutoff. */
  retiredNativeTurnIds?: string[];
  workspacePath?: string;
  status: TaskStatus;
  messages: ChatMessage[];
  activities: Activity[];
  /** Conservative estimate of the retained transcript heap. This is used to
   * bound the renderer cache; it is not a measurement of process RSS. */
  estimatedTranscriptBytes: number;
  approvals: PendingApproval[];
  queuedTurns: QueuedTurn[];
  agents: AgentRecord[];
  /** Only child activity created at or after this root turn belongs in the
   * live crew panel. A new user prompt advances this boundary. */
  agentRunStartedAt?: number;
  /** Stable identity of that root run; two runs never share one. */
  agentRunId?: string;
  /**
   * What the Review panel shows for this thread, including where it came from
   * and what it is taken against. Typed so no other surface can drop an
   * unrelated command's stdout into the review state.
   */
  diff: ReviewDiff;
  usage: TokenUsageView | null;
  /** Local-provider transcript changes not yet acknowledged by durable disk
   * persistence. Dirty transcripts are never eligible for memory eviction. */
  transcriptDirty: boolean;
  /** Window/cursor metadata for Codex history loaded into this task. */
  history: ThreadHistoryState;
  unread: boolean;
  error?: string;
  updatedAt: number;
}

/** Steering is unsafe while the active turn is presenting its response. */
export function isAssistantOutputActive(task: ThreadTaskState | undefined): boolean {
  return Boolean(
    task?.status === "running"
    && task.activeTurnId
    && task.assistantOutputTurnId === task.activeTurnId,
  );
}

export interface HistoryReadBoundary {
  /** Entries newer than this snapshot, including its live turn, survive a stale read. */
  preserveAfterOrder: number;
  messageSnapshots: ReadonlyMap<string, ChatMessage>;
  activitySnapshots: ReadonlyMap<string, Activity>;
}

export interface HistoryHydrationOptions {
  /** Local disk trails renderer observations; provider history is authoritative. */
  source?: "local";
  /** Background readers must not acknowledge the host user's unread output. */
  preserveUnread?: boolean;
  /** Confirmed, stopped native rollback only; never preserve deleted timeline rows. */
  replaceTimeline?: boolean;
}

const transcriptPins = new Map<string, number>();

/** Independent readers own independent, idempotently released pins. */
export function pinTaskTranscript(threadId: string): () => void {
  transcriptPins.set(threadId, (transcriptPins.get(threadId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (transcriptPins.get(threadId) ?? 1) - 1;
    if (remaining > 0) transcriptPins.set(threadId, remaining);
    else transcriptPins.delete(threadId);
  };
}

/** Native host ticks materialize text even when WebKit suspends animation frames. */
export function drainTaskDeltas(): void {
  if (deltaFrame !== null) {
    if (typeof requestAnimationFrame === "function") cancelAnimationFrame(deltaFrame as number);
    else clearTimeout(deltaFrame);
    deltaFrame = null;
  }
  useTaskStore.getState().flushDeltas();
}

/** Capture before requesting history, while the pending/live identity is still known. */
export function captureHistoryReadBoundary(task: ThreadTaskState | undefined): HistoryReadBoundary {
  let lastOrder = 0;
  let firstLiveOrder = Infinity;
  for (const entries of [task?.messages ?? [], task?.activities ?? []]) {
    for (const entry of entries) {
      lastOrder = Math.max(lastOrder, entry.timelineOrder ?? 0);
      if (task?.activeTurnId && entry.turnId === task.activeTurnId) firstLiveOrder = Math.min(firstLiveOrder, entry.timelineOrder ?? Infinity);
    }
  }
  const preserveAfterOrder = Math.min(lastOrder,
    task?.pendingTurnStartOrder === undefined ? Infinity : task.pendingTurnStartOrder - 1, firstLiveOrder - 1);
  return { preserveAfterOrder,
    messageSnapshots: new Map((task?.messages ?? []).filter((entry) => (entry.timelineOrder ?? -1) > preserveAfterOrder).map((entry) => [entry.id, entry])),
    activitySnapshots: new Map((task?.activities ?? []).filter((entry) => (entry.timelineOrder ?? -1) > preserveAfterOrder).map((entry) => [entry.id, entry])),
  };
}

interface TaskStoreState {
  activeThreadId: string | null;
  /** Selection survives hiding the window and switching to a paired host.
   * Only a foreground local conversation acknowledges incoming output. */
  viewingLocal: boolean;
  setViewingLocal: (visible: boolean) => void;
  tasks: Record<string, ThreadTaskState>;
  /** Changes only when approval contents change, never for transcript deltas. */
  approvalQueryToken: object;
  statuses: Record<string, TaskStatus>;
  /** A workflow owns its thread across turns and command steps, including idle gaps. */
  workflowOwners: Record<string, WorkflowThreadOwner>;
  setWorkflowOwner: (threadId: string, owner: WorkflowThreadOwner | null) => void;
  /** Open managed parent runs by root thread. Absent for almost every thread. */
  parentRuns: Record<string, ParentRun>;
  updateParentRun: (threadId: string, update: (run: ParentRun | undefined) => ParentRun | null | undefined) => void;
  /** The user ended this run: nothing may start for it afterwards. A disarmed
   * cutoff record can retain removal ownership until Stop is confirmed. */
  stopParentRun: (threadId: string, retirement: ParentRunRetirement, pendingCutoff?: ParentRun) => void;
  setActiveThread: (threadId: string | null) => void;
  ensureTask: (threadId: string, workspacePath?: string) => void;
  hydrateTask: (threadId: string, messages: ChatMessage[], activities: Activity[], workspacePath?: string, history?: ThreadHistoryState, readBoundary?: HistoryReadBoundary, options?: HistoryHydrationOptions) => void;
  setHistory: (threadId: string, patch: Partial<ThreadHistoryState>) => void;
  prependHistory: (threadId: string, messages: ChatMessage[], activities: Activity[], patch: Partial<ThreadHistoryState>) => void;
  setTranscriptDirty: (threadId: string, dirty: boolean) => void;
  appendUserMessage: (threadId: string, message: ChatMessage) => void;
  /** Attach a late provider identity without reopening a settled or newer turn. */
  bindUserMessageTurn: (threadId: string, messageId: string, turnId: string) => void;
  setMessageSteerStatus: (threadId: string, messageId: string, status: ChatMessage["steerStatus"], steerRuntimeId?: string) => void;
  removeMessage: (threadId: string, messageId: string) => void;
  startAssistantMessage: (threadId: string, message: ChatMessage) => void;
  queueAssistantDelta: (threadId: string, itemId: string, delta: string, turnId?: string) => void;
  queueReasoningDelta: (threadId: string, itemId: string, delta: string, source: "summary" | "content", turnId?: string) => void;
  flushDeltas: () => void;
  completeMessage: (threadId: string, message: ChatMessage) => void;
  upsertActivity: (threadId: string, activity: Activity) => void;
  beginNativeActivation: (threadId: string, activationId: string) => void;
  setActiveTurn: (threadId: string, turnId?: string) => boolean;
  completeTurn: (threadId: string, turnId: string | undefined, status: TaskStatus, preserveThreadState?: boolean) => boolean;
  setTaskStatus: (threadId: string, status: TaskStatus, error?: string) => void;
  setDiff: (threadId: string, diff: ReviewDiff) => void;
  /** `turnId` attributes the usage to a prompt turn; it defaults to the active turn. */
  setUsage: (threadId: string, usage: TokenUsageView | null, turnId?: string) => void;
  addUsage: (threadId: string, usage: TokenUsageView, eventId?: string, turnId?: string) => void;
  upsertAgent: (threadId: string, agent: AgentRecord) => void;
  /** `typedFollowUp` means the user typed this turn, not the queue or a feature. */
  beginAgentRun: (threadId: string, startedAt?: number, parentDispatchId?: string, typedFollowUp?: boolean) => void;
  enqueueApproval: (approval: PendingApproval) => void;
  resolveApproval: (threadId: string, approvalId: string | number) => void;
  clearApprovals: (threadId: string) => void;
  /** Bumped by every queue mutation so subscribers can skip per-token store writes. */
  queueRevision: number;
  enqueueTurn: (threadId: string, text: string, attachments: AttachmentRecord[], options?: { resolveSkillMentions?: false; skillInvocationText?: string; deliverAt?: number; remoteDelivery?: RemoteQueuedDelivery; localTarget?: LocalQueueTarget }) => QueuedTurn;
  setRemoteQueuedDisposition: (threadId: string, queuedTurnId: string, disposition: RemoteQueuedDelivery["disposition"], errorCode?: string) => void;
  /** Move due timed prompts into the FIFO at their delivery time. */
  releaseTimedTurns: (threadId: string, queuedTurnIds: string[]) => void;
  /** Persist that these prompts' times passed unobserved; works for restored, unopened threads. */
  markTimedTurnsMissed: (threadId: string, queuedTurnIds: string[], missedAt?: number) => void;
  /** Explicit user action: a pending or missed timed prompt joins the FIFO now. */
  releaseTimedTurnNow: (threadId: string, queuedTurnId: string) => boolean;
  /** Set a new future delivery time; the entry leaves the FIFO until then. */
  rescheduleQueuedTurn: (threadId: string, queuedTurnId: string, deliverAt: number) => boolean;
  beginQueuedTurnEdit: (threadId: string, queuedTurnId: string) => boolean;
  finishQueuedTurnEdit: (threadId: string, queuedTurnId: string, text?: string) => boolean;
  setQueuedTurnStatus: (threadId: string, queuedTurnId: string, status: QueuedTurnStatus, error?: string) => void;
  removeQueuedTurn: (threadId: string, queuedTurnId: string) => void;
  clearUnread: (threadId: string) => void;
  removeTask: (threadId: string) => void;
}

interface ApprovalQuerySnapshot {
  count: number;
  candidates: PendingApproval[];
  activeThreadId?: string | null;
  pending: PendingApproval | null;
}

const approvalQuerySnapshots = new WeakMap<object, ApprovalQuerySnapshot>();

function isBlockingApproval(approval: PendingApproval): boolean {
  return !(approval.method === "item/tool/requestUserInput" && approval.params.isBlocking === false);
}

/**
 * Threads among `threadIds` that only the user can unblock right now. An
 * explicitly nonblocking request does not hold a child, so it never hides a
 * separate mailbox question from the parent. Parent follow-up scheduling, its
 * notice and its waiting view all read this one rule.
 */
export function threadsHeldForUser(state: Pick<TaskStoreState, "tasks">, threadIds: readonly string[]): string[] {
  return threadIds.filter((id) => state.tasks[id]?.approvals.some(isBlockingApproval));
}

function isInlineApproval(approval: PendingApproval): boolean {
  return !(approval.method === "claude/can_use_tool" && approval.params.tool_name === "AskUserQuestion")
    && approval.method !== "item/tool/requestUserInput"
    && approval.method !== "cursor/ask_question"
    && approval.method !== "mcpServer/elicitation/request";
}

function approvalQuerySnapshot(state: TaskStoreState): ApprovalQuerySnapshot {
  const cached = approvalQuerySnapshots.get(state.approvalQueryToken);
  if (cached) return cached;
  const snapshot: ApprovalQuerySnapshot = { count: 0, candidates: [], pending: null };
  // Preserve task insertion order for equal timestamps, and the first blocking
  // request within each task. Text-only publications reuse this exact snapshot.
  for (const task of Object.values(state.tasks)) {
    let candidate: PendingApproval | undefined;
    for (const approval of task.approvals) {
      if (!isBlockingApproval(approval)) continue;
      snapshot.count += 1;
      candidate ??= approval;
    }
    if (candidate) snapshot.candidates.push(candidate);
  }
  approvalQuerySnapshots.set(state.approvalQueryToken, snapshot);
  return snapshot;
}

export function selectInlineApproval(state: TaskStoreState): PendingApproval | null {
  if (!state.activeThreadId) return null;
  const candidate = state.tasks[state.activeThreadId]?.approvals.find(isBlockingApproval);
  return candidate && isInlineApproval(candidate) ? candidate : null;
}

export function selectPendingApprovalCount(state: TaskStoreState): number {
  return approvalQuerySnapshot(state).count;
}

export function selectPendingApproval(state: TaskStoreState): PendingApproval | null {
  const snapshot = approvalQuerySnapshot(state);
  if (snapshot.activeThreadId === state.activeThreadId) return snapshot.pending;
  let earliest: PendingApproval | null = null;
  for (const candidate of snapshot.candidates) {
    if (candidate.threadId === state.activeThreadId && isInlineApproval(candidate)) continue;
    if (!earliest || candidate.receivedAt < earliest.receivedAt) earliest = candidate;
  }
  snapshot.activeThreadId = state.activeThreadId;
  snapshot.pending = earliest;
  return earliest;
}

interface PendingAssistantDelta {
  text: string;
  turnId?: string;
}

const pendingDeltas = new Map<string, Map<string, PendingAssistantDelta>>();
// A renderer can receive a suffix before its local transcript is loaded. Such
// a row has observed bytes, but no durable prefix yet. This is not a marker for
// ordinary new messages in a resident conversation.
const localDeltaRowsWithoutHistory = new Map<string, Set<string>>();
const localTranscriptThreads = new Set<string>();
// streaming=false in a local snapshot is presentation metadata, not a
// provider's item-completed receipt. Exact admitted live deltas may reopen
// these rows; completeMessage retires this permission.
const locallyHydratedAssistantRows = new Map<string, Set<string>>();
const pendingReasoningItems = new Map<string, Set<string>>();
const reasoningStreams = new Map<string, { summary: string; content: string; turnId?: string; localPrefix?: string; withoutHistory?: boolean }>();
/** Activity statuses after which no further deltas belong to the row. */
const TERMINAL_ACTIVITY_STATUSES = new Set(["completed", "cancelled", "interrupted", "failed", "error"]);

/** Drop every buffered reasoning stream (and its pending flush) for a thread. */
function clearReasoningBuffers(threadId: string): void {
  pendingReasoningItems.delete(threadId);
  for (const key of reasoningStreams.keys()) {
    if (key.startsWith(`${threadId}\0`)) reasoningStreams.delete(key);
  }
}

/** Test seam: whether a reasoning item still holds a streaming buffer. */
export function hasBufferedReasoningForTests(threadId: string, itemId: string): boolean {
  return reasoningStreams.has(`${threadId}\0${itemId}`);
}
let deltaFrame: number | ReturnType<typeof setTimeout> | null = null;
let timelineSequence = 0;

function withTimelineOrder<T extends { timelineOrder?: number }>(entry: T): T {
  if (entry.timelineOrder !== undefined) {
    timelineSequence = Math.max(timelineSequence, entry.timelineOrder);
    return entry;
  }
  return { ...entry, timelineOrder: ++timelineSequence };
}

type HydrationEntry = { kind: "message"; entry: ChatMessage } | { kind: "activity"; entry: Activity };

/** Merge the read's chronology with locally observed rows using shared IDs as anchors. */
function mergeHistoryReadEntries(incoming: HydrationEntry[], task: ThreadTaskState | undefined, boundary: HistoryReadBoundary, preservedTurnIds: ReadonlySet<string> = new Set(), authoritativeTerminalTurnIds: ReadonlySet<string> = new Set(), localSource = false): HydrationEntry[] {
  type Node = { value: HydrationEntry; previous?: Node; next?: Node };
  let first: Node | undefined;
  let last: Node | undefined;
  const anchors = new Map<string, Node>();
  const keyFor = (value: HydrationEntry) => `${value.kind}:${value.entry.id}`;
  const locallyObserved = (value: HydrationEntry) => localSource && Boolean(task?.transcriptDirty
    || value.kind === "message" && value.entry.streaming
    || value.kind === "activity" && value.entry.status === "inProgress"
    || task?.activeTurnId && value.entry.turnId === task.activeTurnId);
  for (const value of incoming.sort((left, right) => (left.entry.timelineOrder ?? 0) - (right.entry.timelineOrder ?? 0))) {
    const node: Node = { value, previous: last };
    if (last) last.next = node; else first = node;
    last = node;
    anchors.set(keyFor(value), node);
    if (value.kind === "message" && value.entry.clientMessageId) anchors.set(`message:${value.entry.clientMessageId}`, node);
  }
  // Older shared rows remain chronology anchors, without retaining missing
  // old history or replacing the read's authoritative payload.
  const local: HydrationEntry[] = [
    ...(task?.messages ?? []).map((entry) => ({ kind: "message" as const, entry })),
    ...(task?.activities ?? []).map((entry) => ({ kind: "activity" as const, entry })),
  ].filter((value) => !(value.entry.turnStatus === "interrupted" && value.entry.turnId
      && authoritativeTerminalTurnIds.has(value.entry.turnId))
    && (anchors.has(keyFor(value))
    || locallyObserved(value)
    || (value.entry.timelineOrder ?? -1) > boundary.preserveAfterOrder
    || Boolean(value.entry.turnId && preservedTurnIds.has(value.entry.turnId))))
    .sort((left, right) => (left.entry.timelineOrder ?? 0) - (right.entry.timelineOrder ?? 0));
  const nextAnchor: (Node | undefined)[] = [];
  let next: Node | undefined;
  for (let index = local.length - 1; index >= 0; index -= 1) {
    nextAnchor[index] = next;
    next = anchors.get(keyFor(local[index])) ?? next;
  }
  let previous: Node | undefined;
  for (const [index, value] of local.entries()) {
    const anchor = anchors.get(keyFor(value));
    if (anchor) {
      const snapshot = value.kind === "message" ? boundary.messageSnapshots.get(value.entry.id) : boundary.activitySnapshots.get(value.entry.id);
      if (locallyObserved(value) || value.entry !== snapshot && (value.entry.timelineOrder ?? -1) > boundary.preserveAfterOrder) {
        // Local disk may already lag the captured payload. Authoritative
        // history instead preserves only mutations made during its read.
        anchor.value = { ...value, entry: { ...anchor.value.entry, ...value.entry, id: anchor.value.entry.id } } as HydrationEntry;
      }
      previous = anchor;
      continue;
    }
    const following = nextAnchor[index];
    const node: Node = { value, previous: following ? following.previous : previous ?? last, next: following ?? previous?.next };
    if (node.previous) node.previous.next = node; else first = node;
    if (node.next) node.next.previous = node; else last = node;
    previous = node;
  }
  const result: HydrationEntry[] = [];
  for (let node = first; node; node = node.next) {
    const { timelineOrder: _oldOrder, ...entry } = node.value.entry;
    result.push({ ...node.value, entry: withTimelineOrder({ ...entry, timelineOrder: undefined }) } as HydrationEntry);
  }
  return result;
}

function emptyTask(threadId: string, workspacePath?: string): ThreadTaskState {
  return {
    threadId,
    workspacePath,
    status: "idle",
    messages: [],
    activities: [],
    estimatedTranscriptBytes: 0,
    approvals: [],
    queuedTurns: queuedTurnsCache[threadId] ?? [],
    agents: [],
    diff: EMPTY_REVIEW_DIFF,
    usage: usageForThread(threadId)?.usage ?? null,
    transcriptDirty: false,
    history: EMPTY_THREAD_HISTORY,
    unread: false,
    updatedAt: Date.now(),
  };
}

/** Most hydrated transcripts kept in renderer memory at once. */
const MAX_HYDRATED_TRANSCRIPTS = 12;
const DEFAULT_TRANSCRIPT_CACHE_HIGH_WATER_BYTES = 64 * 1024 * 1024;
const DEFAULT_TRANSCRIPT_CACHE_LOW_WATER_BYTES = 48 * 1024 * 1024;
let transcriptCacheHighWaterBytes = DEFAULT_TRANSCRIPT_CACHE_HIGH_WATER_BYTES;
let transcriptCacheLowWaterBytes = DEFAULT_TRANSCRIPT_CACHE_LOW_WATER_BYTES;
/** A transcript this recently touched may still have a debounced disk save
 * pending; never evict it, or the re-hydrate would read a stale file. */
const EVICT_MIN_IDLE_MS = 5 * 60_000;

const UTF16_BYTES_PER_CODE_UNIT = 2;
const MESSAGE_BASE_BYTES = 160;
const ACTIVITY_BASE_BYTES = 192;
const ATTACHMENT_BASE_BYTES = 96;
const AGENT_ACTIVITY_BASE_BYTES = 128;
const ARRAY_SLOT_BYTES = 8;

function stringBytes(value: string | undefined): number {
  return (value?.length ?? 0) * UTF16_BYTES_PER_CODE_UNIT;
}

function estimateMessageBytes(message: ChatMessage): number {
  const attachments = message.attachments ?? [];
  const skillReferences = validSkillReferences(message.text, message.skillReferences);
  return MESSAGE_BASE_BYTES
    + stringBytes(message.id)
    + stringBytes(message.role)
    + stringBytes(message.text)
    + stringBytes(message.clientMessageId)
    + (message.questions ? stringBytes(JSON.stringify(message.questions)) : 0)
    + stringBytes(message.turnId)
    + stringBytes(message.turnStatus)
    + stringBytes(message.phase)
    + stringBytes(message.steerStatus)
    + stringBytes(message.steerRuntimeId)
    + stringBytes(message.skillsFolder)
    + estimateSkillDependencyBytes(message.skillDependencies)
    + estimateSkillUsageBytes(message.skillUsage)
    + skillReferences.reduce((total, reference) => total + 48 + stringBytes(reference.name) + stringBytes(reference.path), skillReferences.length * ARRAY_SLOT_BYTES)
    + attachments.reduce((total, attachment) => total
      + ATTACHMENT_BASE_BYTES
      + stringBytes(attachment.path)
      + stringBytes(attachment.name)
      + stringBytes(attachment.kind), attachments.length * ARRAY_SLOT_BYTES);
}

/** Tool evidence (edit sides, written text, patches) can be tens of KB per
 * step: it counts toward the transcript cache like the rest of the row. */
function estimateToolEvidenceBytes(tool: Activity["tool"]): number {
  if (!tool) return 0;
  return 64 + stringBytes(tool.name) + stringBytes(tool.path) + stringBytes(tool.pattern) + stringBytes(tool.query) + stringBytes(tool.url)
    + stringBytes(tool.content)
    + (tool.edits ?? []).reduce((total, edit) => total + ARRAY_SLOT_BYTES + stringBytes(edit.old) + stringBytes(edit.new), 0)
    + (tool.patches ?? []).reduce((total, patch) => total + ARRAY_SLOT_BYTES + stringBytes(patch.path) + stringBytes(patch.diff), 0);
}

function estimateActivityBytes(activity: Activity): number {
  const agent = activity.agent;
  const coordination = activity.coordination;
  const threadIds = agent?.threadIds ?? [];
  return ACTIVITY_BASE_BYTES
    + stringBytes(activity.id)
    + stringBytes(activity.kind)
    + stringBytes(activity.workType)
    + stringBytes(activity.title)
    + stringBytes(activity.detail)
    + stringBytes(activity.status)
    + stringBytes(activity.turnId)
    + stringBytes(activity.turnStatus)
    + estimateSkillUsageBytes(activity.skillUsage)
    + estimateToolEvidenceBytes(activity.tool)
    + (activity.compaction ? 32 + stringBytes(activity.compaction.boundaryId) + stringBytes(activity.compaction.endStatusId) : 0)
    + (coordination ? 64 + stringBytes(coordination.provenance) + stringBytes(coordination.tool)
      + stringBytes(coordination.childId) + stringBytes(coordination.messageId)
      + Object.entries(coordination.receipt ?? {}).reduce((total, [key, value]) => total + 16 + stringBytes(key)
        + (typeof value === "string" ? stringBytes(value) : 8), 0) : 0)
    + (agent ? AGENT_ACTIVITY_BASE_BYTES
      + stringBytes(agent.action)
      + stringBytes(agent.provider)
      + stringBytes(agent.model)
      + stringBytes(agent.task)
      + threadIds.reduce((total, threadId) => total + ARRAY_SLOT_BYTES + stringBytes(threadId), 0)
      : 0);
}

/** Estimate retained transcript data without serializing or reading string
 * contents. JavaScript strings expose their length in constant time. */
export function estimateTranscriptBytes(messages: ChatMessage[], activities: Activity[]): number {
  return messages.reduce((total, message) => total + ARRAY_SLOT_BYTES + estimateMessageBytes(message), 0)
    + activities.reduce((total, activity) => total + ARRAY_SLOT_BYTES + estimateActivityBytes(activity), 0);
}

/** Restore bounded provider metadata without erasing an observed Skill result
 * with an older pending snapshot. A saved Claude compaction start is not
 * evidence that its old process is still alive.
 * Keep live turns intact, but never restart an animation from an idle snapshot.
 * The metadata gate leaves Codex's separate runtime-history policy unchanged. */
function restoreHistoryActivity(activity: Activity, task?: ThreadTaskState): Activity {
  const live = task?.activities.find((entry) => entry.id === activity.id);
  // Runtime-history replays may omit renderer-observed provenance. Retain it
  // only for the same exact tool row/turn; a changed title cannot inherit it.
  if (!activity.coordination && live?.coordination && activity.turnId && activity.turnId === live.turnId
    && activity.title === live.title && activity.kind === live.kind) {
    activity = { ...activity, coordination: { ...live.coordination,
      ...(activity.status !== live.status || activity.detail !== live.detail ? { receipt: undefined } : {}) } };
  }
  if (live?.skillUsage) {
    const observed = validSkillUsage(live.skillUsage);
    const incoming = activity.skillUsage === undefined ? observed : validSkillUsage(activity.skillUsage);
    let retainedOutcome = false;
    const skillUsage = incoming.map((usage) => {
      if (usage.status !== "pending") return usage;
      const settled = observed.find((known) => known.source === usage.source && known.name === usage.name
        && known.path === usage.path && (known.status === "loaded" || known.status === "failed"));
      if (settled) retainedOutcome = true;
      return settled ?? usage;
    });
    activity = { ...activity, skillUsage, ...(retainedOutcome ? { status: live.status, detail: live.detail } : {}) };
  }
  activity = sanitizeSkillUsage(activity);
  if (activity.kind !== "compaction" || !activity.compaction || activity.status !== "inProgress") return activity;
  if (live && live.status !== "inProgress") return live;
  if ((task?.status === "running" || task?.status === "starting")
    && task.activeTurnId && activity.turnId === task.activeTurnId) return activity;
  return { ...activity, status: "unconfirmed", title: "Compaction ended" };
}

function adjustedBytes(current: number, previous: number, next: number): number {
  return Math.max(0, current - previous + next);
}

/** A Codex user-item event can beat the turn/start response that supplies the
 * turn id. Correlate it only with unacknowledged rows inside the pending-start
 * boundary, and never let a replay from an older known turn consume them. */
function pendingStartUserEchoIndex(task: ThreadTaskState, incoming: ChatMessage): number {
  const turnId = incoming.turnId;
  const threshold = task.pendingTurnStartOrder;
  if (incoming.role !== "user" || !turnId || threshold === undefined || task.status !== "starting" || task.activeTurnId) return -1;
  if (task.lastCompletedTurnId === turnId) return -1;
  const knownBeforePendingStart = [...task.messages, ...task.activities].some((entry) => (
    entry.turnId === turnId
    && entry.timelineOrder !== undefined
    && entry.timelineOrder < threshold
  ));
  if (knownBeforePendingStart) return -1;
  return task.messages.findIndex((entry) => (
    !entry.turnId
    && entry.timelineOrder !== undefined
    && entry.timelineOrder >= threshold
    && userEchoIndex([{ ...entry, turnId }], incoming) === 0
  ));
}

/** Keeps byte-budget tests small instead of allocating tens of megabytes. */
export function setTranscriptCacheByteBudgetForTests(highWaterBytes: number, lowWaterBytes = highWaterBytes): void {
  transcriptCacheHighWaterBytes = highWaterBytes;
  transcriptCacheLowWaterBytes = Math.min(lowWaterBytes, highWaterBytes);
}

/**
 * Visited threads hydrate their full transcript into memory and, without this,
 * never release it — a day of touring large threads grows the renderer
 * monotonically. On every thread switch, drop the messages/activities of the
 * coldest idle threads beyond a small working set; they rehydrate from disk
 * (or runtime history) on the next visit. Everything that must survive —
 * approvals, queued turns, agent rosters, statuses — stays on the task shell.
 */
function evictColdTranscripts(
  state: TaskStoreState,
  activeThreadId: string | null,
): Record<string, ThreadTaskState> | null {
  const hydrated = Object.values(state.tasks).filter(
    (task) => task.messages.length > 0 || task.activities.length > 0,
  );
  let hydratedCount = hydrated.length;
  let hydratedBytes = hydrated.reduce((total, task) => total + task.estimatedTranscriptBytes, 0);
  const bytesOverHighWater = hydratedBytes > transcriptCacheHighWaterBytes;
  if (hydratedCount <= MAX_HYDRATED_TRANSCRIPTS && !bytesOverHighWater) return null;
  const now = Date.now();
  const victims = hydrated
    .filter((task) => (
      task.threadId !== activeThreadId
      && !transcriptPins.has(task.threadId)
      && state.statuses[task.threadId] !== "starting"
      && state.statuses[task.threadId] !== "running"
      && !state.workflowOwners[task.threadId]
      // An automatic continuation needs this history: a provider cannot resume
      // from a task whose transcript has been released.
      && !state.parentRuns[task.threadId]?.autoResume
      && task.approvals.length === 0
      && task.queuedTurns.length === 0
      && !task.transcriptDirty
      && now - task.updatedAt > EVICT_MIN_IDLE_MS
    ))
    .sort((left, right) => left.updatedAt - right.updatedAt);
  if (victims.length === 0) return null;
  const evictableBytes = victims.reduce((total, task) => total + task.estimatedTranscriptBytes, 0);
  const protectedCount = hydratedCount - victims.length;
  const protectedBytes = Math.max(0, hydratedBytes - evictableBytes);
  // Hysteresis is useful only when its target is reachable. If protected work
  // already exceeds the high-water mark, byte eviction cannot fix the breach
  // and must not punish every otherwise useful cold transcript. If only the
  // low-water target is unreachable, release enough to return below high.
  const byteTarget = !bytesOverHighWater || protectedBytes >= transcriptCacheHighWaterBytes
    ? null
    : protectedBytes <= transcriptCacheLowWaterBytes
      ? transcriptCacheLowWaterBytes
      : transcriptCacheHighWaterBytes;
  const canSatisfyCountCap = protectedCount < MAX_HYDRATED_TRANSCRIPTS;
  const tasks = { ...state.tasks };
  for (const task of victims) {
    const mustReduceCount = canSatisfyCountCap && hydratedCount > MAX_HYDRATED_TRANSCRIPTS;
    const mustReduceBytes = byteTarget !== null && hydratedBytes > byteTarget;
    if (!mustReduceCount && !mustReduceBytes) break;
    // A cursor describes the window that was just discarded. Keeping it on
    // the shell would let an empty transcript request page two and silently
    // skip the recent page when the thread is revisited.
    tasks[task.threadId] = {
      ...task,
      messages: [],
      activities: [],
      estimatedTranscriptBytes: 0,
      history: EMPTY_THREAD_HISTORY,
    };
    hydratedCount -= 1;
    hydratedBytes = Math.max(0, hydratedBytes - task.estimatedTranscriptBytes);
    pendingDeltas.delete(task.threadId);
    localDeltaRowsWithoutHistory.delete(task.threadId);
    localTranscriptThreads.delete(task.threadId);
    locallyHydratedAssistantRows.delete(task.threadId);
    clearReasoningBuffers(task.threadId);
  }
  return hydratedCount === hydrated.length ? null : tasks;
}

function scheduleDeltaFlush(flush: () => void): void {
  if (deltaFrame !== null) return;
  if (typeof requestAnimationFrame === "function") {
    deltaFrame = requestAnimationFrame(() => {
      deltaFrame = null;
      flush();
    });
  } else {
    deltaFrame = setTimeout(() => {
      deltaFrame = null;
      flush();
    }, 16);
  }
}

function completedTurnStatus(status: TaskStatus): Turn["status"] {
  if (status === "interrupted") return "interrupted";
  if (status === "error") return "failed";
  if (status === "completed") return "completed";
  return "inProgress";
}

/** Only runtime completion or non-user records seal a turn; user echoes may
 * carry completed while the provider is still working. */
function terminalStatusForTurn(task: ThreadTaskState | undefined, turnId?: string): Activity["turnStatus"] {
  if (!task || !turnId) return undefined;
  if (task.lastCompletedTurnId === turnId && task.lastCompletedTurnStatus) {
    const status = completedTurnStatus(task.lastCompletedTurnStatus);
    if (status !== "inProgress") return status;
  }
  if (turnId === task.activeTurnId) return undefined;
  for (const records of [task.activities, task.messages]) {
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const record = records[index];
      if (record.turnId !== turnId || ("role" in record && record.role === "user")) continue;
      if (record.turnStatus && record.turnStatus !== "inProgress") return record.turnStatus;
    }
  }
  return undefined;
}

function settledSteerStatus(status: ChatMessage["steerStatus"], terminal: boolean): ChatMessage["steerStatus"] {
  return terminal && (status === "sending" || status === "queued") ? "unconfirmed" : status;
}

/** A late new row stays inside its recorded turn, before the next prompt.
 * Existing rows retain their original position in upsertActivity. */
function historicalActivityOrder(task: ThreadTaskState, turnId?: string): number | undefined {
  if (!turnId || turnId === task.activeTurnId) return undefined;
  let last = -Infinity;
  for (const records of [task.messages, task.activities]) {
    for (const record of records) {
      if (record.turnId === turnId && record.timelineOrder !== undefined) last = Math.max(last, record.timelineOrder);
    }
  }
  if (!Number.isFinite(last)) return undefined;
  let next = Infinity;
  for (const records of [task.messages, task.activities]) {
    for (const record of records) {
      if (record.timelineOrder !== undefined && record.timelineOrder > last) next = Math.min(next, record.timelineOrder);
    }
  }
  // Equal orders preserve arrival order in the stable timeline merge, and
  // cannot round into the next prompt after many late rows.
  return Number.isFinite(next) ? last : undefined;
}

function isFinalizedAssistantMessage(message: ChatMessage): boolean {
  return message.streaming === false
    || message.turnStatus === "completed"
    || message.turnStatus === "interrupted"
    || message.turnStatus === "failed";
}

export const useTaskStore = create<TaskStoreState>((set, get) => ({
  activeThreadId: null,
  viewingLocal: true,
  setViewingLocal: (visible) => set((state) => {
    if (state.viewingLocal === visible) return state;
    const id = state.activeThreadId;
    if (!visible || !id || !state.tasks[id]?.unread) return { viewingLocal: visible };
    return { viewingLocal: true, tasks: { ...state.tasks, [id]: { ...state.tasks[id], unread: false } } };
  }),
  tasks: {},
  approvalQueryToken: {},
  statuses: {},
  workflowOwners: {},
  queueRevision: 0,
  parentRuns: loadParentRuns(),
  updateParentRun: (threadId, update) => set((state) => {
    const parentRuns = withParentRun(state.parentRuns, threadId, update(state.parentRuns[threadId]));
    return parentRuns === state.parentRuns ? state : { parentRuns };
  }),
  stopParentRun: (threadId, retirement, pendingCutoff) => {
    parentRunStopEpochs.set(threadId, parentRunStopEpoch(threadId) + 1);
    if (retirement === "stop") {
      // Stop can race a successful terminal event. Do not let that success
      // restart a queue automatically on the next renderer attachment.
      const pending = storedQueuedTurnsForThread(threadId).filter((row) => row.localRecovery && row.status === "queued");
      try { pauseLocalQueueRecovery(threadId, pending, "Stopped. Review this follow-up before retrying."); }
      catch { /* A failed queue save must never block the provider cutoff. */ }
    }
    parentRunRetirements.set(threadId, retirement);
    try {
      set((state) => {
        // Never publish a transient absent run while Stop still awaits its
        // cutoff: synchronous subscribers can auto-archive on that absence.
        const parentRuns = withParentRun(state.parentRuns, threadId, pendingCutoff ?? null);
        return parentRuns === state.parentRuns ? state : { parentRuns };
      });
    } finally {
      parentRunRetirements.delete(threadId);
    }
  },
  setWorkflowOwner: (threadId, owner) => set((state) => {
    const existing = state.workflowOwners[threadId];
    if (owner && existing?.runId === owner.runId && existing.workflowId === owner.workflowId) return state;
    if (!owner && !existing) return state;
    const workflowOwners = { ...state.workflowOwners };
    if (owner) workflowOwners[threadId] = owner;
    else delete workflowOwners[threadId];
    return { workflowOwners };
  }),
  setActiveThread: (threadId) => set((state) => {
    const tasks = evictColdTranscripts(state, threadId);
    if (!threadId || !state.tasks[threadId] || !state.viewingLocal) {
      return tasks ? { activeThreadId: threadId, tasks } : { activeThreadId: threadId };
    }
    const base = tasks ?? state.tasks;
    return {
      activeThreadId: threadId,
      tasks: { ...base, [threadId]: { ...base[threadId], unread: false } },
    };
  }),
  ensureTask: (threadId, workspacePath) => set((state) => {
    if (state.tasks[threadId]) {
      if (!workspacePath || state.tasks[threadId].workspacePath === workspacePath) return state;
      return { tasks: { ...state.tasks, [threadId]: { ...state.tasks[threadId], workspacePath } } };
    }
    return {
      tasks: { ...state.tasks, [threadId]: emptyTask(threadId, workspacePath) },
      statuses: { ...state.statuses, [threadId]: "idle" },
    };
  }),
  hydrateTask: (threadId, messages, activities, workspacePath, history, readBoundary, options) => set((state) => {
    let existing = state.tasks[threadId];
    const removedApprovals = Boolean(options?.replaceTimeline && existing?.approvals.length);
    if (options?.replaceTimeline && existing) {
      if (existing.status === "starting" || existing.status === "running") throw new Error("Cannot replace the history of a live turn.");
      pendingDeltas.delete(threadId); clearReasoningBuffers(threadId);
      existing = { ...existing, messages: [], activities: [], approvals: [], activeTurnId: undefined, lastCompletedTurnId: undefined };
      state = { ...state, tasks: { ...state.tasks, [threadId]: existing } };
    }
    const local = options?.source === "local";
    if (local) localTranscriptThreads.add(threadId);
    else localTranscriptThreads.delete(threadId);
    if (local) {
      const rows = locallyHydratedAssistantRows.get(threadId) ?? new Set<string>();
      const residentIds = new Set((existing?.messages ?? []).map((message) => message.id));
      for (const message of messages) {
        if (["completed", "interrupted", "failed"].includes(message.turnStatus ?? "")) rows.delete(message.id);
        else if (message.role === "assistant" && message.streaming === false && !residentIds.has(message.id)) rows.add(message.id);
      }
      if (rows.size) locallyHydratedAssistantRows.set(threadId, rows);
    } else locallyHydratedAssistantRows.delete(threadId);
    const suffixRows = localDeltaRowsWithoutHistory.get(threadId);
    if (local && suffixRows?.size) {
      const existingById = new Map((existing?.messages ?? []).map((message) => [message.id, message]));
      messages = messages.map((message) => {
        if (!suffixRows.has(message.id)) return message;
        const observed = existingById.get(message.id);
        // The marker proves these bytes were observed without any resident
        // history. Attach the durable prefix exactly once before later deltas.
        if (observed) existingById.set(message.id, { ...observed, text: `${message.text}${observed.text}` });
        return existing?.activeTurnId === message.turnId
          && !["completed", "interrupted", "failed"].includes(message.turnStatus ?? "")
          ? { ...message, streaming: true } : message;
      });
      if (existing) {
        // Use a temporary immutable view; the normal chronology merge below
        // still owns the final task update and byte accounting.
        state = { ...state, tasks: { ...state.tasks, [threadId]: { ...existing,
          messages: existing.messages.map((message) => existingById.get(message.id) ?? message) } } };
      }
      localDeltaRowsWithoutHistory.delete(threadId);
    } else if (!local) localDeltaRowsWithoutHistory.delete(threadId);
    if (local) {
      const observedActivities = new Map((state.tasks[threadId]?.activities ?? []).map((activity) => [activity.id, activity]));
      for (const activity of activities) {
        const stream = reasoningStreams.get(`${threadId}\0${activity.id}`);
        if (!stream?.withoutHistory) continue;
        stream.localPrefix = activity.detail ?? "";
        stream.withoutHistory = false;
        const observed = observedActivities.get(activity.id);
        if (observed) observedActivities.set(activity.id, { ...observed,
          detail: `${stream.localPrefix}${stream.content || stream.summary}`.trim() });
      }
      const task = state.tasks[threadId];
      if (task && [...observedActivities.values()].some((activity, index) => activity !== task.activities[index])) {
        state = { ...state, tasks: { ...state.tasks, [threadId]: { ...task,
          activities: task.activities.map((activity) => observedActivities.get(activity.id) ?? activity) } } };
      }
    }
    const currentExisting = state.tasks[threadId];
    const incomingMessagesById = new Map(messages.map((message) => [message.id, message]));
    const existingMessagesById = new Map((currentExisting?.messages ?? []).map((message) => [message.id, message]));
    const existingActivitiesById = new Map((currentExisting?.activities ?? []).map((activity) => [activity.id, activity]));
    const representedTurnIds = new Set([...messages, ...activities].flatMap((entry) => entry.turnId ? [entry.turnId] : []));
    const authoritativeTerminalTurnIds = new Set((local && existing?.transcriptDirty ? [] : [...messages, ...activities])
      .filter((entry) => !("role" in entry && entry.role === "user")
        && (entry.turnStatus === "completed" || entry.turnStatus === "failed"))
      .flatMap((entry) => entry.turnId ? [entry.turnId] : []));
    const incomingSettledTurnIds = new Set([...messages, ...activities]
      .filter((entry) => !("role" in entry && entry.role === "user")
        && entry.turnStatus && entry.turnStatus !== "inProgress")
      .flatMap((entry) => entry.turnId ? [entry.turnId] : []));
    const supersededStoppedEntry = (entry: ChatMessage | Activity) => entry.turnStatus === "interrupted"
      && Boolean(entry.turnId && authoritativeTerminalTurnIds.has(entry.turnId));
    // A new read can omit partially streamed items even after Stop sealed them.
    // Retain that observed evidence only inside turns represented by this page:
    // old pages and deleted history must not reappear from the renderer cache.
    // Non-user durable completion/failure supersedes a local interruption;
    // a completed user echo alone does not prove its turn has ended.
    const preservedStoppedTurnIds = new Set([...(existing?.messages ?? []), ...(existing?.activities ?? [])]
      .filter((entry) => entry.turnStatus === "interrupted" && entry.turnId
        && representedTurnIds.has(entry.turnId) && !authoritativeTerminalTurnIds.has(entry.turnId))
      .map((entry) => entry.turnId!));
    const restoredMessages = options?.replaceTimeline ? messages : restoreQuestionRequests(threadId, messages, activities, !history?.hasMore);
    const reconciled = reconcileUserMessages(restoredMessages, existing?.messages ?? []);
    const hydratedMessages = reconciled.messages.map((message) => {
      const previous = existingMessagesById.get(message.id);
      const stopped = Boolean(message.turnId && preservedStoppedTurnIds.has(message.turnId));
      return withTimelineOrder({
        ...message,
        ...(stopped && previous?.turnId === message.turnId ? { ...previous, id: message.id, timelineOrder: message.timelineOrder } : {}),
        ...(stopped ? { turnStatus: "interrupted" as const, streaming: false } : {}),
        // A reopened disk snapshot is not fresh evidence that its old input
        // is still waiting in a live process. Retain it as uncertain until an
        // exact-owner lifecycle event confirms delivery again.
        steerStatus: settledSteerStatus(message.steerStatus, stopped
          || (local && (!message.turnId || currentExisting?.activeTurnId !== message.turnId))
          || Boolean(message.turnId && (incomingSettledTurnIds.has(message.turnId) || terminalStatusForTurn(existing, message.turnId)))),
        // Same-ID user reconciliation retains local presentation metadata.
        // Once non-user history proves a terminal result, its durable prompt
        // status must also supersede the local Stop snapshot.
        ...(message.role === "user" && supersededStoppedEntry(message) && incomingMessagesById.has(message.id)
          ? { turnStatus: incomingMessagesById.get(message.id)!.turnStatus } : {}),
        ...(message.phase === undefined && previous?.phase ? { phase: previous.phase } : {}),
        turnDurationMs: message.turnDurationMs ?? durationForTurn(threadId, message.turnId),
      });
    });
    // The turns-derived history may exclude the incomplete turn's partially
    // streamed assistant message. Keep it, along with an optimistic user
    // message that may have been appended while the paged read was in flight,
    // so hydration cannot erase a send that is already on screen.
    const hydratedMessageIds = new Set(hydratedMessages.map((message) => message.id));
    const preservedEntries: Array<
      { kind: "message"; entry: ChatMessage }
      | { kind: "activity"; entry: Activity }
    > = (existing?.messages ?? [])
      .filter((message) => (
        message.streaming
        || Boolean(message.questions?.length)
        || (message.role === "user" && !message.turnId)
        || Boolean(existing?.activeTurnId && message.turnId === existing.activeTurnId)
        || Boolean(readBoundary && (message.timelineOrder ?? -1) > readBoundary.preserveAfterOrder)
        || Boolean(message.turnId && preservedStoppedTurnIds.has(message.turnId))
      ) && !supersededStoppedEntry(message) && !hydratedMessageIds.has(message.id) && !reconciled.matchedIds.has(message.id))
      .map((entry) => ({ kind: "message" as const, entry }));
    const hydratedActivities = activities.map((activity) => {
      const previous = existingActivitiesById.get(activity.id);
      const stopped = Boolean(activity.turnId && preservedStoppedTurnIds.has(activity.turnId));
      // Runtime history does not necessarily retain renderer-observed native
      // assignment identities. Keep only provenance from this exact row/turn
      // for children the incoming row still represents; legacy rows stay unknown.
      const retainedActivationIds = activity.agent && activity.agent.activationIds === undefined
        && activity.turnId && previous?.turnId === activity.turnId && previous.agent?.activationIds
        ? Object.fromEntries((activity.agent.threadIds ?? []).flatMap((childId) => {
          const activationId = previous.agent?.activationIds?.[childId];
          return activationId?.trim() ? [[childId, activationId]] : [];
        })) : undefined;
      const restored = {
        ...restoreHistoryActivity(activity, existing),
        ...(stopped && previous?.turnId === activity.turnId ? { ...previous, id: activity.id, timelineOrder: activity.timelineOrder } : {}),
        ...(stopped ? { turnStatus: "interrupted" as const } : {}),
        ...(retainedActivationIds && Object.keys(retainedActivationIds).length
          ? { agent: { ...activity.agent!, activationIds: retainedActivationIds } } : {}),
        ...(activity.workType === undefined && previous?.workType ? { workType: previous.workType } : {}),
        turnDurationMs: activity.turnDurationMs ?? durationForTurn(threadId, activity.turnId),
      };
      const liveChild = restored.kind === "agent" && restored.agent?.action === "spawn"
        && restored.agent.threadIds?.some((childId) => ["starting", "running"].includes(state.statuses[childId] ?? "idle"));
      return withTimelineOrder(stopped && !liveChild && isActiveAgentRecord(restored.status ?? "")
        ? { ...restored, status: "interrupted" }
        : restored);
    });
    const hydratedActivityIds = new Set(hydratedActivities.map((activity) => activity.id));
    preservedEntries.push(...(existing?.activities ?? [])
      .filter((activity) => (
        activity.status === "inProgress"
        || Boolean(existing?.activeTurnId && activity.turnId === existing.activeTurnId)
        || Boolean(readBoundary && (activity.timelineOrder ?? -1) > readBoundary.preserveAfterOrder)
        || Boolean(activity.turnId && preservedStoppedTurnIds.has(activity.turnId))
      ) && !supersededStoppedEntry(activity) && !hydratedActivityIds.has(activity.id))
      .map((entry) => ({ kind: "activity" as const, entry })));
    preservedEntries.sort((left, right) => (left.entry.timelineOrder ?? Number.MAX_SAFE_INTEGER) - (right.entry.timelineOrder ?? Number.MAX_SAFE_INTEGER));
    const inFlight: ChatMessage[] = [];
    const inFlightActivities: Activity[] = [];
    for (const preserved of preservedEntries) {
      const { timelineOrder: _order, ...entry } = preserved.entry;
      if (preserved.kind === "message") inFlight.push(withTimelineOrder(entry as ChatMessage));
      else inFlightActivities.push(withTimelineOrder(restoreHistoryActivity(entry as Activity, existing)));
    }
    const mergeBoundary = readBoundary ?? (local ? captureHistoryReadBoundary(existing) : preservedStoppedTurnIds.size ? {
      preserveAfterOrder: Infinity, messageSnapshots: new Map<string, ChatMessage>(), activitySnapshots: new Map<string, Activity>(),
    } : undefined);
    const mergedReadEntries = mergeBoundary ? mergeHistoryReadEntries([
      ...hydratedMessages.map((entry) => ({ kind: "message" as const, entry })),
      ...hydratedActivities.map((entry) => ({ kind: "activity" as const, entry })),
      ...preservedEntries.filter((value) => (value.entry.timelineOrder ?? -1) <= mergeBoundary.preserveAfterOrder
        && !(value.entry.turnId && preservedStoppedTurnIds.has(value.entry.turnId))),
    ], currentExisting, mergeBoundary, preservedStoppedTurnIds, authoritativeTerminalTurnIds, local) : undefined;
    const nextMessages = mergedReadEntries ? mergedReadEntries.flatMap((value) => value.kind === "message" ? [value.entry] : []) : [...hydratedMessages, ...inFlight];
    const nextActivities = mergedReadEntries ? mergedReadEntries.flatMap((value) => value.kind === "activity" ? [value.entry] : []) : [...hydratedActivities, ...inFlightActivities];
    const nextTasks = {
      ...state.tasks,
      [threadId]: {
        ...(existing ?? emptyTask(threadId, workspacePath)),
        workspacePath: workspacePath ?? existing?.workspacePath,
        messages: nextMessages,
        activities: nextActivities,
        estimatedTranscriptBytes: estimateTranscriptBytes(nextMessages, nextActivities),
        // Hydration is not a write receipt. Local rows preserved above remain
        // protected until the save scheduler acknowledges their revision.
        transcriptDirty: local ? existing?.transcriptDirty ?? false : false,
        history: history ?? existing?.history ?? EMPTY_THREAD_HISTORY,
        unread: options?.preserveUnread || !state.viewingLocal ? existing?.unread ?? false : false,
        updatedAt: Date.now(),
      },
    };
    const statuses = state.statuses[threadId] === undefined
      ? { ...state.statuses, [threadId]: "idle" as const }
      : state.statuses;
    const evictedTasks = evictColdTranscripts({ ...state, tasks: nextTasks, statuses }, state.activeThreadId);
    return { tasks: evictedTasks ?? nextTasks, statuses, ...(removedApprovals ? { approvalQueryToken: {} } : {}) };
  }),
  setHistory: (threadId, patch) => set((state) => {
    const task = state.tasks[threadId];
    if (!task) return state;
    return { tasks: { ...state.tasks, [threadId]: { ...task, history: { ...task.history, ...patch }, updatedAt: Date.now() } } };
  }),
  prependHistory: (threadId, messages, activities, patch) => set((state) => {
    const task = state.tasks[threadId];
    if (!task) return state;
    const restoredMessages = restoreQuestionRequests(threadId, messages.map((message) => sanitizeSkillUsage(sanitizeMessageSkillDependencies(message))), activities, patch.hasMore === false);
    const existingIds = new Set<string>();
    let oldestOrder = 0;
    let hasOrder = false;
    for (const entry of task.messages) {
      existingIds.add(entry.id);
      if (entry.timelineOrder === undefined) continue;
      oldestOrder = hasOrder ? Math.min(oldestOrder, entry.timelineOrder) : entry.timelineOrder;
      hasOrder = true;
    }
    for (const entry of task.activities) {
      existingIds.add(entry.id);
      if (entry.timelineOrder === undefined) continue;
      oldestOrder = hasOrder ? Math.min(oldestOrder, entry.timelineOrder) : entry.timelineOrder;
      hasOrder = true;
    }
    const seenIds = new Set(existingIds);
    const incoming = [...restoredMessages.map((entry) => ({ kind: "message" as const, entry })), ...activities.map((entry) => ({ kind: "activity" as const, entry }))]
      .sort((left, right) => (left.entry.timelineOrder ?? 0) - (right.entry.timelineOrder ?? 0));
    const uniqueIncoming = incoming.filter(({ entry }) => {
      if (seenIds.has(entry.id)) return false;
      seenIds.add(entry.id);
      return true;
    });
    const nextMessages: ChatMessage[] = [];
    const nextActivities: Activity[] = [];
    uniqueIncoming.forEach(({ kind, entry }, index) => {
      const timelineOrder = oldestOrder - uniqueIncoming.length + index;
      if (kind === "message") nextMessages.push({ ...entry, timelineOrder,
        steerStatus: settledSteerStatus(entry.steerStatus, Boolean(terminalStatusForTurn(task, entry.turnId))
          || (localTranscriptThreads.has(threadId) && (!entry.turnId || task.activeTurnId !== entry.turnId))),
      });
      else nextActivities.push({ ...restoreHistoryActivity(entry as Activity), timelineOrder });
    });
    if (!nextMessages.length && !nextActivities.length && Object.keys(patch).length === 0) return state;
    return {
      tasks: {
        ...state.tasks,
        [threadId]: {
          ...task,
          messages: [...nextMessages, ...task.messages],
          activities: [...nextActivities, ...task.activities],
          estimatedTranscriptBytes: task.estimatedTranscriptBytes
            + estimateTranscriptBytes(nextMessages, nextActivities),
          history: { ...task.history, ...patch },
          updatedAt: Date.now(),
        },
      },
    };
  }),
  setTranscriptDirty: (threadId, dirty) => set((state) => {
    if (!dirty) localDeltaRowsWithoutHistory.delete(threadId);
    const task = state.tasks[threadId];
    if (!task || task.transcriptDirty === dirty) return state;
    return {
      tasks: {
        ...state.tasks,
        [threadId]: { ...task, transcriptDirty: dirty },
      },
    };
  }),
  appendUserMessage: (threadId, message) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    if (task.messages.some((entry) => entry.id === message.id || entry.clientMessageId === message.id)) return state;
    const candidate = { ...sanitizeSkillUsage(sanitizeMessageSkillDependencies(message)), clientMessageId: message.id, turnId: message.turnId ?? task.activeTurnId,
      createdAt: message.createdAt ?? Date.now() };
    // A very fast child can deliver its runtime echo before spawn returns.
    const echoedIndex = task.messages.findIndex((entry) => Boolean(message.turnId) && entry.role === "user" && !entry.clientMessageId
      && userEchoIndex([candidate], entry) === 0);
    if (echoedIndex >= 0) {
      const previous = task.messages[echoedIndex];
      const messages = [...task.messages];
      messages[echoedIndex] = { ...previous, text: candidate.text, attachments: candidate.attachments, clientMessageId: candidate.id,
        ...(candidate.provenance ? { provenance: candidate.provenance } : {}),
        steerStatus: previous.steerStatus === "read" ? "read" : candidate.steerStatus ?? previous.steerStatus,
        steerRuntimeId: candidate.steerRuntimeId ?? previous.steerRuntimeId,
        skillReferences: candidate.skillReferences ?? previous.skillReferences, skillsFolder: candidate.skillsFolder ?? previous.skillsFolder,
        skillDependencies: candidate.skillDependencies ?? previous.skillDependencies,
        skillUsage: candidate.skillUsage ?? previous.skillUsage,
        createdAt: previous.createdAt ?? candidate.createdAt,
        ...(candidate.model ? { model: candidate.model } : {}), ...(candidate.effort ? { effort: candidate.effort } : {}) };
      return { tasks: { ...state.tasks, [threadId]: { ...task, messages,
        estimatedTranscriptBytes: adjustedBytes(task.estimatedTranscriptBytes, estimateMessageBytes(previous), estimateMessageBytes(messages[echoedIndex])) } } };
    }
    const nextMessage = withTimelineOrder(candidate);
    const pendingTurnStartOrder = task.pendingTurnStartOrder
      ?? (task.status === "starting" && !task.activeTurnId ? nextMessage.timelineOrder : undefined);
    return { tasks: { ...state.tasks, [threadId]: {
      ...task,
      pendingTurnStartOrder,
      messages: [...task.messages, nextMessage],
      estimatedTranscriptBytes: task.estimatedTranscriptBytes + ARRAY_SLOT_BYTES + estimateMessageBytes(nextMessage),
      updatedAt: Date.now(),
    } } };
  }),
  bindUserMessageTurn: (threadId, messageId, turnId) => set((state) => {
    const task = state.tasks[threadId];
    if (!task || !turnId.trim()) return state;
    const index = task.messages.findIndex((message) => message.role === "user"
      && (message.id === messageId || message.clientMessageId === messageId));
    if (index < 0) return state;
    const previous = task.messages[index];
    // A provider echo or a newer activation may already own this entry.
    if (previous.turnId && previous.turnId !== turnId) return state;
    const terminal = terminalStatusForTurn(task, turnId);
    if (previous.turnId === turnId && (!terminal || previous.turnStatus === terminal)) return state;
    const next = { ...previous, turnId, ...(terminal ? { turnStatus: terminal } : {}) };
    const messages = [...task.messages];
    messages[index] = next;
    return { tasks: { ...state.tasks, [threadId]: {
      ...task,
      messages,
      estimatedTranscriptBytes: adjustedBytes(task.estimatedTranscriptBytes, estimateMessageBytes(previous), estimateMessageBytes(next)),
      transcriptDirty: true,
      updatedAt: Date.now(),
    } } };
  }),
  setMessageSteerStatus: (threadId, messageId, status, steerRuntimeId) => set((state) => {
    const task = state.tasks[threadId];
    if (!task) return state;
    const index = task.messages.findIndex((message) => message.role === "user" && (message.id === messageId || message.clientMessageId === messageId));
    const previous = task.messages[index];
    if (!previous || (steerRuntimeId !== undefined && previous.steerRuntimeId && previous.steerRuntimeId !== steerRuntimeId)) return state;
    // An invoke may resolve after lifecycle delivery or turn completion. Keep
    // the stronger read evidence, and never revive a finished turn's spinner.
    status = previous.steerStatus === "read" ? "read"
      : settledSteerStatus(status, Boolean(terminalStatusForTurn(task, previous.turnId)));
    if (index < 0 || (task.messages[index].steerStatus === status
      && (steerRuntimeId === undefined || task.messages[index].steerRuntimeId === steerRuntimeId))) return state;
    const messages = [...task.messages];
    messages[index] = { ...previous, steerStatus: status, ...(steerRuntimeId !== undefined ? { steerRuntimeId } : {}) };
    return { tasks: { ...state.tasks, [threadId]: {
      ...task,
      messages,
      estimatedTranscriptBytes: adjustedBytes(task.estimatedTranscriptBytes, estimateMessageBytes(previous), estimateMessageBytes(messages[index])),
      updatedAt: Date.now(),
    } } };
  }),
  removeMessage: (threadId, messageId) => set((state) => {
    localDeltaRowsWithoutHistory.get(threadId)?.delete(messageId);
    locallyHydratedAssistantRows.get(threadId)?.delete(messageId);
    const task = state.tasks[threadId];
    const removed = task?.messages.filter((message) => message.id === messageId) ?? [];
    if (!task || removed.length === 0) return state;
    const removedBytes = estimateTranscriptBytes(removed, []);
    return {
      tasks: {
        ...state.tasks,
        [threadId]: {
          ...task,
          pendingTurnStartOrder: removed.some((message) => task.pendingTurnStartOrder === message.timelineOrder)
            ? undefined
            : task.pendingTurnStartOrder,
          messages: task.messages.filter((message) => message.id !== messageId),
          estimatedTranscriptBytes: Math.max(0, task.estimatedTranscriptBytes - removedBytes),
          updatedAt: Date.now(),
        },
      },
    };
  }),
  startAssistantMessage: (threadId, message) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    // A delta may have reached the renderer before item/started. In that case
    // keep its text and original timeline position, but retain phase metadata
    // from the start event. Replayed starts must not reopen a sealed message.
    const existingIndex = task.messages.findIndex((entry) => entry.id === message.id);
    if (existingIndex >= 0) {
      const previous = task.messages[existingIndex];
      const phase = message.phase ?? previous.phase;
      if (phase === previous.phase) return state;
      const next = { ...previous, phase };
      const messages = [...task.messages];
      messages[existingIndex] = next;
      return { tasks: { ...state.tasks, [threadId]: { ...task, messages,
        estimatedTranscriptBytes: adjustedBytes(task.estimatedTranscriptBytes, estimateMessageBytes(previous), estimateMessageBytes(next)) } } };
    }
    // A reply that starts while its turn runs here gets its arrival time;
    // replayed or hydrated history never acquires an invented one.
    const live = task.status === "running" || task.status === "starting";
    const started = withTimelineOrder<ChatMessage>({ ...message, streaming: true, turnId: message.turnId ?? task.activeTurnId,
      ...(message.createdAt === undefined && live ? { createdAt: Date.now() } : {}) });
    const assistantOutputTurnId = task.status === "running"
      && Boolean(started.text)
      && started.turnId === task.activeTurnId
      ? task.activeTurnId
      : task.assistantOutputTurnId;
    return { tasks: { ...state.tasks, [threadId]: {
      ...task,
      messages: [...task.messages, started],
      estimatedTranscriptBytes: task.estimatedTranscriptBytes + ARRAY_SLOT_BYTES + estimateMessageBytes(started),
      assistantOutputTurnId,
      unread: (!state.viewingLocal || state.activeThreadId !== threadId),
      updatedAt: Date.now(),
    } } };
  }),
  queueAssistantDelta: (threadId, itemId, delta, turnId) => {
    if (!delta) return;
    // Delta text is frame-batched below, but the steering lock must become
    // authoritative synchronously. Otherwise a click in that frame can still
    // reach turn/steer even though final output has already started arriving.
    const currentTask = get().tasks[threadId];
    const deltaTurnId = turnId ?? currentTask?.activeTurnId;
    if (deltaTurnId && deltaTurnId === currentTask?.activeTurnId
      && locallyHydratedAssistantRows.get(threadId)?.has(itemId)) {
      locallyHydratedAssistantRows.get(threadId)?.delete(itemId);
      set((state) => {
        const task = state.tasks[threadId];
        if (!task || task.activeTurnId !== deltaTurnId) return state;
        const index = task.messages.findIndex((message) => message.id === itemId && message.turnId === deltaTurnId);
        if (index < 0 || ["completed", "interrupted", "failed"].includes(task.messages[index].turnStatus ?? "")) return state;
        const messages = [...task.messages];
        messages[index] = { ...messages[index], streaming: true };
        return { tasks: { ...state.tasks, [threadId]: { ...task, messages } } };
      });
    }
    if (currentTask?.messages.at(-1)?.id !== itemId
      && !pendingDeltas.get(threadId)?.has(itemId)
      && !currentTask?.messages.some((message) => message.id === itemId)
      && !currentTask?.messages.some((message) => message.role === "user"
        && (!message.turnId || message.turnId === deltaTurnId))) {
      const rows = localDeltaRowsWithoutHistory.get(threadId) ?? new Set<string>();
      rows.add(itemId);
      localDeltaRowsWithoutHistory.set(threadId, rows);
    }
    if (currentTask?.activeTurnId && deltaTurnId === currentTask.activeTurnId && currentTask.assistantOutputTurnId !== currentTask.activeTurnId) {
      set((state) => {
        const current = state.tasks[threadId];
        if (!current?.activeTurnId || current.assistantOutputTurnId === current.activeTurnId) return state;
        return {
          tasks: {
            ...state.tasks,
            [threadId]: { ...current, assistantOutputTurnId: current.activeTurnId, updatedAt: Date.now() },
          },
        };
      });
    }
    const byItem = pendingDeltas.get(threadId) ?? new Map<string, PendingAssistantDelta>();
    const pending = byItem.get(itemId);
    byItem.set(itemId, { text: `${pending?.text ?? ""}${delta}`, turnId: pending?.turnId ?? deltaTurnId });
    pendingDeltas.set(threadId, byItem);
    recordStreamingDelta(threadId, delta.length, performance.now(), deltaTurnId);
    scheduleDeltaFlush(get().flushDeltas);
  },
  queueReasoningDelta: (threadId, itemId, delta, source, turnId) => {
    const key = `${threadId}\0${itemId}`;
    const current = get().tasks[threadId];
    const existing = current?.activities.find((activity) => activity.id === itemId);
    const owner = turnId ?? existing?.turnId ?? current?.activeTurnId;
    if (TERMINAL_ACTIVITY_STATUSES.has(existing?.status ?? "") || terminalStatusForTurn(current, owner)) return;
    const reasoningAlreadyKnown = reasoningStreams.has(key)
      || Boolean(current?.activities.some((activity) => (
        activity.id === itemId
        && (!current.activeTurnId || !activity.turnId || activity.turnId === current.activeTurnId)
      )));
    if (delta && !reasoningAlreadyKnown && current?.activeTurnId && owner === current.activeTurnId && current.assistantOutputTurnId === current.activeTurnId) {
      set((state) => {
        const task = state.tasks[threadId];
        if (!task || task.assistantOutputTurnId !== task.activeTurnId) return state;
        return {
          tasks: {
            ...state.tasks,
            [threadId]: { ...task, assistantOutputTurnId: undefined, updatedAt: Date.now() },
          },
        };
      });
    }
    const stream = reasoningStreams.get(key) ?? { summary: "", content: "", turnId: owner,
      ...(localTranscriptThreads.has(threadId) && existing?.detail ? { localPrefix: existing.detail } : {}),
      withoutHistory: !existing && !current?.messages.some((message) => message.role === "user"
        && (!message.turnId || message.turnId === owner)) };
    stream[source] = `${stream[source]}${delta}`;
    reasoningStreams.set(key, stream);
    const items = pendingReasoningItems.get(threadId) ?? new Set<string>();
    items.add(itemId);
    pendingReasoningItems.set(threadId, items);
    recordStreamingDelta(threadId, delta.length, performance.now(), current?.activeTurnId);
    scheduleDeltaFlush(get().flushDeltas);
  },
  flushDeltas: () => {
    if (!pendingDeltas.size && !pendingReasoningItems.size) return;
    const flushStartedAt = performance.now();
    const batch = new Map(pendingDeltas);
    const reasoningBatch = new Map(pendingReasoningItems);
    pendingDeltas.clear();
    pendingReasoningItems.clear();
    set((state) => {
      const tasks = { ...state.tasks };
      const threadIds = new Set([...batch.keys(), ...reasoningBatch.keys()]);
      for (const threadId of threadIds) {
        const task = tasks[threadId] ?? emptyTask(threadId);
        let estimatedTranscriptBytes = task.estimatedTranscriptBytes;
        let messages = task.messages;
        let messagesCopied = false;
        for (const [itemId, pending] of batch.get(threadId) ?? []) {
          const { text: delta } = pending;
          const index = messages.findIndex((message) => message.id === itemId);
          if (index < 0) {
            const nextMessage = withTimelineOrder<ChatMessage>({ id: itemId, role: "assistant", text: delta, streaming: true, turnId: pending.turnId ?? task.activeTurnId });
            messages = [...messages, nextMessage];
            estimatedTranscriptBytes += ARRAY_SLOT_BYTES + estimateMessageBytes(nextMessage);
            messagesCopied = true;
          } else {
            const message = messages[index];
            // item/completed supplies authoritative text before turn completion;
            // a terminal turn also seals rows that had no item/completed event.
            if (isFinalizedAssistantMessage(message)) continue;
            if (!messagesCopied) {
              messages = [...messages];
              messagesCopied = true;
            }
            messages[index] = { ...message, text: `${message.text}${delta}`, streaming: true };
            estimatedTranscriptBytes = adjustedBytes(
              estimatedTranscriptBytes,
              estimateMessageBytes(message),
              estimateMessageBytes(messages[index]),
            );
          }
        }
        let activities = task.activities;
        let activitiesCopied = false;
        for (const itemId of reasoningBatch.get(threadId) ?? []) {
          const stream = reasoningStreams.get(`${threadId}\0${itemId}`);
          const detail = `${stream?.localPrefix ?? ""}${stream?.content || stream?.summary || ""}`.trim();
          if (!detail) continue;
          const index = activities.findIndex((activity) => activity.id === itemId);
          const owner = stream?.turnId ?? activities[index]?.turnId ?? task.activeTurnId;
          if (TERMINAL_ACTIVITY_STATUSES.has(activities[index]?.status ?? "") || terminalStatusForTurn(task, owner)) continue;
          const activity: Activity = { id: itemId, kind: "reasoning", title: "Model thinking", detail, status: "inProgress", turnId: owner,
            timelineOrder: historicalActivityOrder(task, owner) };
          if (index < 0) {
            const nextActivity = withTimelineOrder(activity);
            activities = [...activities, nextActivity];
            estimatedTranscriptBytes += ARRAY_SLOT_BYTES + estimateActivityBytes(nextActivity);
            activitiesCopied = true;
          } else {
            if (!activitiesCopied) {
              activities = [...activities];
              activitiesCopied = true;
            }
            const previous = activities[index];
            activities[index] = { ...previous, ...activity, turnId: activity.turnId ?? previous.turnId, turnStatus: activity.turnStatus ?? previous.turnStatus, timelineOrder: previous.timelineOrder };
            estimatedTranscriptBytes = adjustedBytes(
              estimatedTranscriptBytes,
              estimateActivityBytes(previous),
              estimateActivityBytes(activities[index]),
            );
          }
        }
        tasks[threadId] = { ...task, messages, activities, estimatedTranscriptBytes, unread: (!state.viewingLocal || state.activeThreadId !== threadId), updatedAt: Date.now() };
      }
      return { tasks };
    });
    recordStreamingFlush(new Set([...batch.keys(), ...reasoningBatch.keys()]), flushStartedAt, performance.now());
  },
  completeMessage: (threadId, message) => {
    localDeltaRowsWithoutHistory.get(threadId)?.delete(message.id);
    locallyHydratedAssistantRows.get(threadId)?.delete(message.id);
    // Drop any queued deltas for this item so a flush scheduled before the
    // completion event cannot re-append the tail of the finalized text.
    const queuedForThread = pendingDeltas.get(threadId);
    queuedForThread?.delete(message.id);
    if (queuedForThread?.size === 0) pendingDeltas.delete(threadId);
    return set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const byId = task.messages.findIndex((entry) => entry.id === message.id);
    const sanitized = sanitizeSkillUsage(sanitizeMessageSkillDependencies(message));
    const normalized = sanitized.role === "user" ? { ...sanitized, ...displayedUserMessage(sanitized.text),
      ...(sanitized.skillReferences !== undefined ? { skillReferences: sanitized.skillReferences } : {}), ...(sanitized.skillsFolder !== undefined ? { skillsFolder: sanitized.skillsFolder } : {}),
      ...(sanitized.skillDependencies !== undefined ? { skillDependencies: sanitized.skillDependencies } : {}) } : sanitized;
    const incoming = { ...normalized, turnId: message.turnId ?? task.activeTurnId };
    const regularEchoIndex = byId >= 0 ? -1 : userEchoIndex(task.messages, incoming);
    const existingIndex = byId >= 0
      ? byId
      : regularEchoIndex >= 0
        ? regularEchoIndex
        : pendingStartUserEchoIndex(task, incoming);
    const original = task.messages[existingIndex];
    const display = original && message.role === "user" && (original.clientMessageId || original.id !== message.id)
      ? { text: original.text, attachments: original.attachments ?? message.attachments, clientMessageId: original.clientMessageId ?? original.id,
        steerStatus: original.steerStatus === "read" || normalized.steerStatus === "read" ? "read" as const : original.steerStatus ?? normalized.steerStatus,
        steerRuntimeId: original.steerRuntimeId ?? normalized.steerRuntimeId,
        skillReferences: original.skillReferences ?? normalized.skillReferences, skillsFolder: original.skillsFolder ?? normalized.skillsFolder,
        skillDependencies: original.skillDependencies ?? normalized.skillDependencies,
        skillUsage: original.skillUsage ?? normalized.skillUsage }
      : {};
    const nextMessage = existingIndex >= 0
      ? { ...original, ...normalized, ...display,
        ...(normalized.phase === undefined && original.phase ? { phase: original.phase } : {}),
        streaming: false, turnId: message.turnId ?? task.messages[existingIndex].turnId ?? task.activeTurnId, turnStatus: message.turnStatus ?? task.messages[existingIndex].turnStatus, timelineOrder: task.messages[existingIndex].timelineOrder }
      : withTimelineOrder({ ...normalized, streaming: false, turnId: message.turnId ?? task.activeTurnId,
        ...(normalized.createdAt === undefined && message.role === "assistant" && task.status === "running"
          && (message.turnId ?? task.activeTurnId) === task.activeTurnId ? { createdAt: Date.now() } : {}) });
    const messages = existingIndex >= 0
      ? task.messages.map((entry, index) => index === existingIndex ? nextMessage : entry)
      : [...task.messages, nextMessage];
    const estimatedTranscriptBytes = existingIndex >= 0
      ? adjustedBytes(task.estimatedTranscriptBytes, estimateMessageBytes(task.messages[existingIndex]), estimateMessageBytes(nextMessage))
      : task.estimatedTranscriptBytes + ARRAY_SLOT_BYTES + estimateMessageBytes(nextMessage);
    const messageTurnId = message.turnId ?? task.activeTurnId;
    const assistantOutputTurnId = task.status === "running"
      && message.role === "assistant"
      && Boolean(message.text)
      && messageTurnId === task.activeTurnId
      ? task.activeTurnId
      : task.assistantOutputTurnId;
    return { tasks: { ...state.tasks, [threadId]: { ...task, messages, estimatedTranscriptBytes, assistantOutputTurnId, unread: (!state.viewingLocal || state.activeThreadId !== threadId), updatedAt: Date.now() } } };
    });
  },
  upsertActivity: (threadId, activity) => {
    activity = sanitizeSkillUsage(activity);
    // A reasoning row that reached any terminal state keeps its detail in the
    // activity; the streaming buffer behind it would otherwise live until the
    // thread is evicted or removed.
    if (activity.kind === "reasoning" && TERMINAL_ACTIVITY_STATUSES.has(activity.status ?? "")) {
      reasoningStreams.delete(`${threadId}\0${activity.id}`);
    }
    set((state) => {
      const task = state.tasks[threadId] ?? emptyTask(threadId);
      const existingIndex = task.activities.findIndex((entry) => entry.id === activity.id);
      const exists = existingIndex >= 0;
      const activityTurnId = activity.turnId ?? task.activities[existingIndex]?.turnId ?? task.activeTurnId;
      const terminal = terminalStatusForTurn(task, activityTurnId);
      const liveChild = activity.kind === "agent" && activity.agent?.action === "spawn"
        && activity.agent.threadIds?.some((childId) => ["starting", "running"].includes(state.statuses[childId] ?? "idle"));
      const incoming = { ...activity, turnId: activityTurnId,
        status: terminal && !liveChild && isActiveAgentRecord(activity.status ?? "") ? terminal : activity.status,
        turnStatus: terminal ?? activity.turnStatus };
      const activities = exists
        ? task.activities.map((entry, index) => {
            if (index !== existingIndex) return entry;
            const representedChildren = activity.agent?.threadIds ?? entry.agent?.threadIds ?? [];
            const terminalSpawn = entry.kind === "agent"
              && entry.agent?.action === "spawn"
              && ["completed", "cancelled", "interrupted", "failed", "error"].includes(entry.status ?? "");
            const stoppedSpawn = ["cancelled", "interrupted"].includes(entry.status ?? "");
            const childrenRemainTerminal = representedChildren.length > 0
              && representedChildren.every((childId) => !["starting", "running"].includes(state.statuses[childId] ?? "idle"));
            const lateReactivation = terminalSpawn
              && isActiveAgentRecord(activity.status ?? "")
              && childrenRemainTerminal;
            const preserveStopped = stoppedSpawn && childrenRemainTerminal;
            return {
              ...incoming,
              // Stop can race final provider events. Once every represented
              // child task is terminal, a late event may enrich the card but
              // must never replace its explicit Stopped outcome.
              status: lateReactivation || preserveStopped ? entry.status : incoming.status,
              ...(activity.workType === undefined && entry.workType ? { workType: entry.workType } : {}),
              ...(activity.skillUsage === undefined && entry.skillUsage ? { skillUsage: entry.skillUsage } : {}),
              ...(!Object.hasOwn(activity, "coordination") && entry.coordination && activityTurnId === entry.turnId
                && activity.title === entry.title && activity.kind === entry.kind ? { coordination: { ...entry.coordination,
                  ...(activity.status !== entry.status || activity.detail !== entry.detail ? { receipt: undefined } : {}) } } : {}),
              turnId: activityTurnId,
              turnStatus: incoming.turnStatus ?? entry.turnStatus,
              timelineOrder: entry.timelineOrder,
            };
          })
        : [...task.activities, withTimelineOrder({ ...incoming, timelineOrder: activity.timelineOrder ?? historicalActivityOrder(task, activityTurnId) })];
      const beginsNewWork = !exists
        && activity.kind !== "warning"
        && activity.status !== "completed"
        && activity.status !== "failed";
      const assistantOutputTurnId = beginsNewWork && activityTurnId === task.assistantOutputTurnId
        ? undefined
        : task.assistantOutputTurnId;
      const estimatedTranscriptBytes = exists
        ? adjustedBytes(
            task.estimatedTranscriptBytes,
            estimateActivityBytes(task.activities[existingIndex]),
            estimateActivityBytes(activities[existingIndex]),
          )
        : task.estimatedTranscriptBytes + ARRAY_SLOT_BYTES + estimateActivityBytes(activities[activities.length - 1]);
      return { tasks: { ...state.tasks, [threadId]: {
        ...task,
        activities,
        estimatedTranscriptBytes,
        assistantOutputTurnId,
        unread: (!state.viewingLocal || state.activeThreadId !== threadId),
        updatedAt: Date.now(),
      } } };
    });
  },
  beginNativeActivation: (threadId, activationId) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const retired = new Set(task.retiredNativeTurnIds ?? []);
    for (const id of [task.activeTurnId, task.lastCompletedTurnId, ...task.messages.map((message) => message.turnId), ...task.activities.map((activity) => activity.turnId)]) {
      if (id) retired.add(id);
    }
    return { tasks: { ...state.tasks, [threadId]: {
      ...task, activeTurnId: undefined, assistantOutputTurnId: undefined,
      pendingNativeActivationId: activationId, retiredNativeTurnIds: [...retired], updatedAt: Date.now(),
    } } };
  }),
  setActiveTurn: (threadId, turnId) => {
    if (turnId && get().tasks[threadId]?.retiredNativeTurnIds?.includes(turnId)) return false;
    bindRuntimePerformanceTurn(threadId, turnId);
    set((state) => {
      const task = state.tasks[threadId] ?? emptyTask(threadId);
      const nativeChild = turnId && Object.values(state.tasks).some((parent) => parent.agents.some((agent) => agent.id === threadId && agent.runtime === "codex"));
      const retired = new Set(task.retiredNativeTurnIds ?? []);
      if (nativeChild) for (const previousId of [task.activeTurnId, task.lastCompletedTurnId]) {
        if (previousId && previousId !== turnId) retired.add(previousId);
      }
      const threshold = turnId ? task.pendingTurnStartOrder : undefined;
      const messages = threshold === undefined
        ? task.messages
        : task.messages.map((message) => !message.turnId && (message.timelineOrder ?? -1) >= threshold ? { ...message, turnId } : message);
      const activities = threshold === undefined
        ? task.activities
        : task.activities.map((activity) => !activity.turnId && (activity.timelineOrder ?? -1) >= threshold ? { ...activity, turnId } : activity);
      const assistantOutputTurnId = turnId && task.assistantOutputTurnId === turnId
        ? task.assistantOutputTurnId
        : undefined;
      return { tasks: { ...state.tasks, [threadId]: {
        ...task,
        activeTurnId: turnId,
        pendingNativeActivationId: turnId ? undefined : task.pendingNativeActivationId,
        ...(nativeChild ? { retiredNativeTurnIds: [...retired] } : {}),
        assistantOutputTurnId,
        pendingTurnStartOrder: turnId ? undefined : task.pendingTurnStartOrder,
        messages,
        activities,
        estimatedTranscriptBytes: threshold === undefined
          ? task.estimatedTranscriptBytes
          : estimateTranscriptBytes(messages, activities),
        updatedAt: Date.now(),
      } } };
    });
    return true;
  },
  completeTurn: (threadId, turnId, status, preserveThreadState = false) => {
    const previousTask = get().tasks[threadId];
    // A completion without a freshly identified child turn is not evidence
    // that a follow-up stopped. Hard runtime/process cutoffs use no turn ID.
    if (turnId && (previousTask?.pendingNativeActivationId || previousTask?.retiredNativeTurnIds?.includes(turnId))) return false;
    // Codex can replay the previous completion before a replacement start has
    // acknowledged its turn ID. Seal that historical row without ending the
    // new preparation or letting its old event own the current run.
    preserveThreadState ||= Boolean(turnId && previousTask?.status === "starting"
      && !previousTask.activeTurnId && previousTask.lastCompletedTurnId === turnId);
    // A local provider may own a replacement start before its native turn ID
    // is acknowledged. Its predecessor may seal history without ending that
    // pending start or clearing its timing, prompts, and approvals.
    const newerTurnActive = preserveThreadState || Boolean(previousTask?.activeTurnId && turnId && previousTask.activeTurnId !== turnId);
    const completedTurnId = turnId ?? previousTask?.activeTurnId;
    const queuedAssistantDeltas = new Map<string, PendingAssistantDelta>();
    const queuedForThread = pendingDeltas.get(threadId);
    for (const [itemId, pending] of queuedForThread ?? []) {
      const belongsToCompletedTurn = completedTurnId
        ? (pending.turnId ? pending.turnId === completedTurnId : !newerTurnActive)
        : !newerTurnActive;
      if (!belongsToCompletedTurn) continue;
      queuedAssistantDeltas.set(itemId, pending);
      queuedForThread?.delete(itemId);
    }
    if (queuedForThread?.size === 0) pendingDeltas.delete(threadId);
    const completedReasoningItems = new Set<string>();
    const reasoningKeyPrefix = `${threadId}\0`;
    for (const [key, stream] of reasoningStreams) {
      if (!key.startsWith(reasoningKeyPrefix)) continue;
      const itemId = key.slice(reasoningKeyPrefix.length);
      const existing = previousTask?.activities.find((activity) => activity.id === itemId);
      // Historical buffers can survive while a newer activation is live.
      // An ID-less cutoff must not rewrite those already-terminal receipts.
      if (existing && (TERMINAL_ACTIVITY_STATUSES.has(existing.status ?? "")
        || ["completed", "interrupted", "failed"].includes(existing.turnStatus ?? ""))) continue;
      const owner = stream.turnId ?? existing?.turnId;
      const belongsToCompletedTurn = completedTurnId
        ? (owner ? owner === completedTurnId : !newerTurnActive)
        : !newerTurnActive;
      if (belongsToCompletedTurn) completedReasoningItems.add(itemId);
    }
    // A terminal/error event can arrive before the animation frame that
    // materializes the last reasoning delta. Drain it before sealing rows and
    // releasing their buffers, or that suffix (even the whole row) is lost.
    // This turn's assistant deltas were claimed above: the flush would give an
    // unidentified one the active turn and mark it streaming past the seal.
    if (pendingReasoningItems.has(threadId)) get().flushDeltas();
    set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const completedTurnId = turnId ?? task.activeTurnId;
    const preserveCurrentThreadState = preserveThreadState || Boolean(turnId && task.status === "starting"
      && !task.activeTurnId && task.lastCompletedTurnId === turnId);
    const newerTurnActive = preserveCurrentThreadState || Boolean(task.activeTurnId && turnId && task.activeTurnId !== turnId);
    const threadStatus = newerTurnActive ? task.status : status;
    const turnStatus = completedTurnStatus(status);
    const elapsedMs = task.workingStartedAt !== undefined
      ? Date.now() - task.workingStartedAt
      : task.pendingTurnDurationMs;
    const turnDurationMs = status === "completed"
      && !newerTurnActive
      && completedTurnId
      && elapsedMs !== undefined
      ? recordTurnDuration(threadId, completedTurnId, elapsedMs)
      : undefined;
    let messagesWithPending = task.messages;
    if (queuedAssistantDeltas.size) {
      messagesWithPending = [...task.messages];
      for (const [itemId, pending] of queuedAssistantDeltas) {
        const index = messagesWithPending.findIndex((message) => message.id === itemId);
        if (index < 0) {
          messagesWithPending.push(withTimelineOrder<ChatMessage>({
            id: itemId, role: "assistant", text: pending.text, turnId: pending.turnId ?? completedTurnId,
          }));
        } else {
          const message = messagesWithPending[index];
          if (!isFinalizedAssistantMessage(message)) messagesWithPending[index] = { ...message, text: `${message.text}${pending.text}` };
        }
      }
    }
    const messages = completedTurnId
      ? messagesWithPending.map((message) => message.turnId === completedTurnId
        ? {
            ...message,
            // A terminal turn cannot still have a streaming message. Sealing
            // it here also lets the timeline identify the final response and
            // collapse the preceding work reliably after crash recovery.
            streaming: false,
            turnStatus,
            steerStatus: settledSteerStatus(message.steerStatus, turnStatus !== "inProgress"),
            turnDurationMs: turnDurationMs ?? message.turnDurationMs,
          }
        : message)
      : messagesWithPending.map((message) => message.role === "assistant" && (message.streaming || queuedAssistantDeltas.has(message.id))
        ? { ...message, streaming: false, turnStatus }
        : message);
    const sealedWithoutTurnId = !completedTurnId && task.messages.some((message) => message.role === "assistant" && message.streaming);
    const terminalAgentStatus = status === "completed"
      ? "completed"
      : status === "interrupted"
        ? "interrupted"
        : "failed";
    const agents = newerTurnActive
      ? task.agents
      : task.agents.map((agent) => {
          if (!isActiveAgentRecord(agent.status)) return agent;
          const childStatus = state.statuses[agent.id];
          // Codex descendants can outlive their parent's turn. Missing child
          // telemetry is unresolved work, not evidence of completion.
          if (agent.runtime === "codex" && (!childStatus || childStatus === "idle")) return agent;
          // A child is live only when its own task says so. Provider-native
          // `started` records occasionally arrive without a matching terminal
          // event; letting the parent record win forever leaves Stop and the
          // concurrency counter stuck after the parent has visibly finished.
          if (childStatus === "starting" || childStatus === "running") return agent;
          return { ...agent, status: terminalAgentStatus };
        });
    const activeAgentIds = new Set(agents.filter((agent) => isActiveAgentRecord(agent.status)).map((agent) => agent.id));
    const activities = task.activities.map((activity) => (completedTurnId
      ? activity.turnId === completedTurnId || (!activity.turnId && completedReasoningItems.has(activity.id))
      : completedReasoningItems.has(activity.id))
        ? (() => {
            const isLiveSpawn = activity.kind === "agent"
              && activity.agent?.action === "spawn"
              && isActiveAgentRecord(activity.status ?? "");
            const representedChildren = activity.agent?.threadIds ?? [];
            const childStillActive = representedChildren.length
              ? representedChildren.some((childThreadId) => activeAgentIds.has(childThreadId)
                || state.statuses[childThreadId] === "starting"
                || state.statuses[childThreadId] === "running")
              : activeAgentIds.size > 0;
            const shouldSettle = activity.status === "inProgress" && !isLiveSpawn
              || (isLiveSpawn && !childStillActive);
            return {
              ...activity,
              // Spawn cards may outlive their parent only while at least one
              // represented child task is genuinely active. This keeps the
              // timeline, composer Stop button, and worker count in agreement.
              status: shouldSettle ? terminalAgentStatus : activity.status,
              // A buffered row can predate the turn/start acknowledgement.
              // The completion owns it under the same rules as its deltas.
              turnId: activity.turnId ?? completedTurnId,
              turnStatus,
              turnDurationMs: turnDurationMs ?? activity.turnDurationMs,
            };
          })()
        : activity);
    const parentUpdates: Record<string, ThreadTaskState> = {};
    if (!newerTurnActive) for (const parent of Object.values(state.tasks)) {
      if (parent.threadId === threadId || !parent.agents.some((agent) => agent.id === threadId)) continue;
      parentUpdates[parent.threadId] = {
        ...parent,
        agents: parent.agents.map((agent) => agent.id === threadId ? { ...agent, status: terminalAgentStatus } : agent),
        activities: parent.activities.map((activity) => {
          if (!activity.agent?.threadIds?.includes(threadId)) return activity;
          const siblingLive = activity.agent.threadIds.some((id) => id !== threadId
            && (state.statuses[id] === "running" || state.statuses[id] === "starting"
              || parent.agents.some((agent) => agent.id === id && isActiveAgentRecord(agent.status))));
          return siblingLive ? activity : { ...activity, status: terminalAgentStatus };
        }),
      };
    }
    const approvals = task.approvals.filter((approval) => approval.method.startsWith("openkiwi/")
      || (newerTurnActive && approval.params.turnId !== completedTurnId));
    const parentRun = newerTurnActive ? undefined : state.parentRuns[threadId];
    const parentRuns = parentRun && rootTurnEndResolver
      ? withParentRun(state.parentRuns, threadId, rootTurnEndResolver(parentRun, { status, completedTurnId, agentRunId: task.agentRunId }))
      : state.parentRuns;
    return {
      parentRuns,
      tasks: {
        ...state.tasks,
        ...parentUpdates,
        [threadId]: {
          ...task,
          messages,
          activities,
          estimatedTranscriptBytes: completedTurnId || queuedAssistantDeltas.size || completedReasoningItems.size || sealedWithoutTurnId
            ? estimateTranscriptBytes(messages, activities)
            : task.estimatedTranscriptBytes,
          agents,
          // Runtime requests belong to the finished turn. Local settings
          // proposals have their own lifetime and remain answerable.
          approvals,
          activeTurnId: task.activeTurnId === turnId || !turnId ? undefined : task.activeTurnId,
          pendingNativeActivationId: newerTurnActive ? task.pendingNativeActivationId : undefined,
          assistantOutputTurnId: completedTurnId === task.assistantOutputTurnId
            ? undefined
            : task.assistantOutputTurnId,
          pendingTurnStartOrder: newerTurnActive ? task.pendingTurnStartOrder : undefined,
          workingStartedAt: newerTurnActive ? task.workingStartedAt : undefined,
          pendingTurnDurationMs: newerTurnActive ? task.pendingTurnDurationMs : undefined,
          // A completion without a turn id (runtime exit, provider crash)
          // must not erase the record of the last turn that really finished —
          // workflow waiters key off it and would otherwise idle out.
          // An explicitly historical completion cannot replace the scheduler's
          // newest receipt (including the completed-before-start-ack guard).
          lastCompletedTurnId: preserveCurrentThreadState ? task.lastCompletedTurnId : completedTurnId ?? task.lastCompletedTurnId,
          lastCompletedTurnStatus: preserveCurrentThreadState ? task.lastCompletedTurnStatus : completedTurnId ? status : task.lastCompletedTurnStatus,
          status: threadStatus,
          unread: (!state.viewingLocal || state.activeThreadId !== threadId) && threadStatus === "completed" ? true : task.unread,
          updatedAt: Date.now(),
        },
      },
      approvalQueryToken: approvals.length === task.approvals.length ? state.approvalQueryToken : {},
      statuses: { ...state.statuses, [threadId]: threadStatus },
    };
    });
    if (!newerTurnActive) {
      // The runtime confirmed the turn is over, whatever the outcome, so no
      // reasoning row of this thread can still be streaming.
      clearReasoningBuffers(threadId);
      completeRuntimePerformanceTurn(
        threadId,
        status === "completed" ? "completed" : status === "interrupted" ? "interrupted" : "error",
        turnId,
      );
    }
    return true;
  },
  setTaskStatus: (threadId, status, error) => {
    const previousTask = get().tasks[threadId];
    const wasWorking = previousTask?.status === "starting" || previousTask?.status === "running";
    const isWorking = status === "starting" || status === "running";
    if (isWorking && !wasWorking) beginRuntimePerformanceTurn(threadId);
    set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const isWorking = status === "starting" || status === "running";
    const wasWorking = task.status === "starting" || task.status === "running";
    const pendingTurnDurationMs = isWorking
      ? (wasWorking ? task.pendingTurnDurationMs : undefined)
      : wasWorking && task.workingStartedAt !== undefined
        ? Date.now() - task.workingStartedAt
        : task.pendingTurnDurationMs;
    let latestPendingUser: number | undefined;
    if (status === "starting" && !wasWorking && !task.activeTurnId) {
      for (let index = task.messages.length - 1; index >= 0; index -= 1) {
        const message = task.messages[index];
        if (message.role === "user" && !message.turnId) {
          latestPendingUser = message.timelineOrder;
          break;
        }
      }
    }
    // Disconnects and systemError may have no turn/completed event. Stop the
    // compaction animation without inventing a successful provider boundary.
    const stalledCompaction = (activity: Activity) => activity.kind === "compaction" && activity.status === "inProgress";
    let estimatedTranscriptBytes = task.estimatedTranscriptBytes;
    const activities = !isWorking && task.activities.some(stalledCompaction)
      ? task.activities.map((activity) => {
          if (!stalledCompaction(activity)) return activity;
          const settled = { ...activity, status: "interrupted" };
          estimatedTranscriptBytes = adjustedBytes(estimatedTranscriptBytes, estimateActivityBytes(activity), estimateActivityBytes(settled));
          return settled;
        })
      : task.activities;
    // Health reconciliation and provider exits can finish a run without a
    // turn/completed event. Resolve in this transaction too: a subscriber must
    // never observe completion before the delegated-work outcome. The active
    // turn is this end's identity; the last completed turn belongs to earlier
    // work and cannot stand in for a continuation that has just stopped.
    const parentRun = wasWorking && !isWorking
      && (status === "completed" || status === "error" || status === "interrupted")
      ? state.parentRuns[threadId] : undefined;
    const parentRuns = parentRun && rootTurnEndResolver
      ? withParentRun(state.parentRuns, threadId, rootTurnEndResolver(parentRun, {
          status, completedTurnId: task.activeTurnId, agentRunId: task.agentRunId,
        }))
      : state.parentRuns;
    return {
      parentRuns,
      tasks: {
        ...state.tasks,
        [threadId]: {
          ...task,
          status,
          pendingNativeActivationId: isWorking ? task.pendingNativeActivationId : undefined,
          error,
          activities,
          estimatedTranscriptBytes,
          assistantOutputTurnId: isWorking ? task.assistantOutputTurnId : undefined,
          pendingTurnStartOrder: task.pendingTurnStartOrder ?? latestPendingUser,
          workingStartedAt: isWorking ? (wasWorking ? task.workingStartedAt ?? Date.now() : Date.now()) : undefined,
          pendingTurnDurationMs,
          unread: (!state.viewingLocal || state.activeThreadId !== threadId) && status === "completed" ? true : task.unread,
          updatedAt: Date.now(),
        },
      },
      statuses: { ...state.statuses, [threadId]: status },
    };
    });
    if (wasWorking && !isWorking) {
      completeRuntimePerformanceTurn(
        threadId,
        status === "completed" ? "completed" : status === "interrupted" ? "interrupted" : status === "error" ? "error" : "abandoned",
      );
    }
  },
  setDiff: (threadId, diff) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    return { tasks: { ...state.tasks, [threadId]: { ...task, diff, updatedAt: Date.now() } } };
  }),
  setUsage: (threadId, usage, turnId) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const persisted = usage ? recordCumulativeUsage(threadId, usage, turnId ?? task.activeTurnId) : null;
    return { tasks: { ...state.tasks, [threadId]: { ...task, usage: persisted, updatedAt: Date.now() } } };
  }),
  addUsage: (threadId, usage, eventId, turnId) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const persisted = recordUsageDelta(threadId, usage, eventId, turnId ?? task.activeTurnId);
    return { tasks: { ...state.tasks, [threadId]: { ...task, usage: persisted, updatedAt: Date.now() } } };
  }),
  upsertAgent: (threadId, agent) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const exists = task.agents.some((entry) => entry.id === agent.id);
    const agents = exists ? task.agents.map((entry) => {
      if (entry.id !== agent.id) return entry;
      const terminal = ["completed", "cancelled", "interrupted", "failed", "error"].includes(entry.status);
      const childRemainsTerminal = !["starting", "running"].includes(state.statuses[agent.id] ?? "idle");
      const lateReactivation = terminal && isActiveAgentRecord(agent.status) && childRemainsTerminal;
      const preserveStopped = ["cancelled", "interrupted"].includes(entry.status) && childRemainsTerminal;
      return { ...entry, ...agent, status: lateReactivation || preserveStopped ? entry.status : agent.status };
    }) : [...task.agents, agent];
    return { tasks: { ...state.tasks, [threadId]: { ...task, agents, updatedAt: Date.now() } } };
  }),
  beginAgentRun: (threadId, startedAt = Date.now(), parentDispatchId, typedFollowUp = false) => set((state) => {
    const task = state.tasks[threadId] ?? emptyTask(threadId);
    const activeAgents = task.agents.filter((agent) => isActiveAgentRecord(agent.status));
    const agentRunId = crypto.randomUUID();
    const parentRun = state.parentRuns[threadId];
    const keepPaused = Boolean(typedFollowUp && !parentDispatchId && parentRun && pausedRunFollowUpResolver?.(parentRun));
    return {
      parentRuns: parentRun ? withParentRun(state.parentRuns, threadId, parentRunAtRunStart(parentRun, agentRunId, parentDispatchId, keepPaused)) : state.parentRuns,
      tasks: {
        ...state.tasks,
        [threadId]: { ...task, agents: activeAgents, agentRunStartedAt: startedAt, agentRunId, updatedAt: Date.now() },
      },
    };
  }),
  enqueueApproval: (approval) => set((state) => {
    const task = state.tasks[approval.threadId] ?? emptyTask(approval.threadId);
    const previous = task.approvals.find((entry) => entry.id === approval.id);
    if (previous && previous.requestKey === approval.requestKey && !(approval.method === "item/tool/requestUserInput"
      && (previous.method !== approval.method || previous.params.turnId !== approval.params.turnId || previous.params.itemId !== approval.params.itemId))) return state;
    // A fresh question can reuse an expired process's numeric ID. Keep exact
    // duplicate events idempotent, but never hide a different question behind it.
    const approvals = previous ? task.approvals.map((entry) => entry === previous ? approval : entry) : [...task.approvals, approval];
    return { approvalQueryToken: {}, tasks: { ...state.tasks, [approval.threadId]: { ...task, approvals, unread: !state.viewingLocal || state.activeThreadId !== approval.threadId, updatedAt: Date.now() } } };
  }),
  resolveApproval: (threadId, approvalId) => set((state) => {
    const task = state.tasks[threadId];
    if (!task) return state;
    const approvals = task.approvals.filter((entry) => entry.id !== approvalId);
    if (approvals.length === task.approvals.length) return state;
    return { approvalQueryToken: {}, tasks: { ...state.tasks, [threadId]: { ...task, approvals, updatedAt: Date.now() } } };
  }),
  clearApprovals: (threadId) => set((state) => {
    const task = state.tasks[threadId];
    if (!task || task.approvals.length === 0) return state;
    return { approvalQueryToken: {}, tasks: { ...state.tasks, [threadId]: { ...task, approvals: [], updatedAt: Date.now() } } };
  }),
  enqueueTurn: (threadId, text, attachments, options) => {
    const queuedTurn: QueuedTurn = {
      id: `queued-${crypto.randomUUID()}`,
      threadId,
      text,
      attachments: attachments.map((attachment) => ({ ...attachment })),
      createdAt: Date.now(),
      status: "queued",
      ...(options?.remoteDelivery ? { remoteDelivery: { ...options.remoteDelivery } }
        : options?.localTarget ? { localTarget: { ...options.localTarget } } : {}),
      ...(options?.resolveSkillMentions === false ? { resolveSkillMentions: false as const } : {}),
      ...(options?.skillInvocationText !== undefined ? { skillInvocationText: options.skillInvocationText } : {}),
      ...(options?.deliverAt !== undefined && validEpoch(options.deliverAt) ? { deliverAt: options.deliverAt } : {}),
    };
    set((state) => {
      const task = state.tasks[threadId] ?? emptyTask(threadId);
      const queuedTurns = [...task.queuedTurns, queuedTurn];
      persistQueuedTurns(threadId, queuedTurns);
      return { queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } };
    });
    return queuedTurn;
  },
  setRemoteQueuedDisposition: (threadId, queuedTurnId, disposition, errorCode) => set((state) => {
    const entries = state.tasks[threadId]?.queuedTurns ?? queuedTurnsCache[threadId];
    if (!entries) return state;
    const queuedTurns = entries.map((entry) => entry.id === queuedTurnId && entry.remoteDelivery ? {
      ...entry,
      remoteDelivery: { ...entry.remoteDelivery, disposition, needsRecovery: false, ...(errorCode ? { errorCode } : {}) },
      ...(disposition === "rejected" || disposition === "uncertain" || disposition === "accepted" ? {
        status: "failed" as const,
        error: disposition === "rejected" ? "Remote access or the delivery target changed before this instruction could run."
          : "Delivery may already have occurred. This instruction will not be sent again automatically.",
      } : {}),
    } : entry);
    persistQueuedTurns(threadId, queuedTurns);
    const task = state.tasks[threadId];
    return { queueRevision: state.queueRevision + 1, ...(task ? { tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns } } } : {}) };
  }),
  releaseTimedTurns: (threadId, queuedTurnIds) => set((state) => {
    const task = state.tasks[threadId];
    if (!task || !queuedTurnIds.length) return state;
    const ids = new Set(queuedTurnIds);
    let changed = false;
    const queuedTurns = task.queuedTurns.map((entry) => {
      if (!ids.has(entry.id) || entry.deliverAt === undefined || entry.releasedAt !== undefined || entry.missedAt !== undefined
        || entry.editing || entry.status === "sending" || entry.deliverAt > Date.now()) return entry;
      changed = true;
      // Ordered by when it became due, not by when the timer happened to run.
      return { ...entry, releasedAt: entry.deliverAt };
    });
    if (!changed) return state;
    persistQueuedTurns(threadId, queuedTurns);
    return { queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } };
  }),
  markTimedTurnsMissed: (threadId, queuedTurnIds, missedAt = Date.now()) => set((state) => {
    const task = state.tasks[threadId];
    const current = task?.queuedTurns ?? queuedTurnsCache[threadId];
    if (!current?.length || !queuedTurnIds.length) return state;
    const ids = new Set(queuedTurnIds);
    let changed = false;
    const queuedTurns = current.map((entry) => {
      if (!ids.has(entry.id) || entry.deliverAt === undefined || entry.releasedAt !== undefined || entry.missedAt !== undefined || entry.status === "sending") return entry;
      changed = true;
      return { ...entry, missedAt };
    });
    if (!changed) return state;
    persistQueuedTurns(threadId, queuedTurns);
    return {
      queueRevision: state.queueRevision + 1,
      ...(task ? { tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } } : {}),
    };
  }),
  releaseTimedTurnNow: (threadId, queuedTurnId) => {
    const task = get().tasks[threadId];
    const entry = task?.queuedTurns.find((item) => item.id === queuedTurnId);
    if (!entry || entry.deliverAt === undefined || entry.releasedAt !== undefined || entry.editing || entry.status === "sending") return false;
    const queuedTurns = task.queuedTurns.map((item) => {
      if (item.id !== queuedTurnId) return item;
      const { missedAt: _missed, ...rest } = item;
      return { ...rest, status: "queued" as const, error: undefined, releasedAt: Math.max(Date.now(), item.createdAt) };
    });
    persistQueuedTurns(threadId, queuedTurns);
    set((state) => ({ queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } }));
    return true;
  },
  rescheduleQueuedTurn: (threadId, queuedTurnId, deliverAt) => {
    const task = get().tasks[threadId];
    const entry = task?.queuedTurns.find((item) => item.id === queuedTurnId);
    if (!entry || entry.status === "sending" || entry.editing || !validEpoch(deliverAt) || deliverAt <= Date.now()) return false;
    const queuedTurns = task.queuedTurns.map((item) => {
      if (item.id !== queuedTurnId) return item;
      const { releasedAt: _released, missedAt: _missed, error: _error, ...rest } = item;
      return { ...rest, status: "queued" as const, deliverAt };
    });
    persistQueuedTurns(threadId, queuedTurns);
    set((state) => ({ queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } }));
    return true;
  },
  beginQueuedTurnEdit: (threadId, queuedTurnId) => {
    const task = get().tasks[threadId];
    const entry = task?.queuedTurns.find((item) => item.id === queuedTurnId);
    if (!entry || entry.status === "sending" || entry.editing || entry.remoteDelivery) return false;
    const queuedTurns = task.queuedTurns.map((item) => item.id === queuedTurnId ? { ...item, editing: true } : item);
    persistQueuedTurns(threadId, queuedTurns);
    set((state) => ({ queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } }));
    return true;
  },
  finishQueuedTurnEdit: (threadId, queuedTurnId, text) => {
    const task = get().tasks[threadId];
    const entry = task?.queuedTurns.find((item) => item.id === queuedTurnId);
    if (!entry?.editing || entry.status === "sending" || entry.remoteDelivery || (text !== undefined && !text.trim())) return false;
    const queuedTurns = task.queuedTurns.map((item) => {
      if (item.id !== queuedTurnId) return item;
      const nextText = text === undefined ? item.text : text.trim();
      const { localRecovery, ...prior } = item;
      return {
        ...prior,
        text: nextText,
        ...(nextText === item.text && localRecovery ? { localRecovery } : {}),
        editing: undefined,
        // Once the displayed prompt changes, the original authored spans no
        // longer identify intent. Retain an explicit empty source so quoted
        // evidence cannot become an accidental skill invocation.
        ...(nextText !== item.text && item.skillInvocationText !== undefined ? { skillInvocationText: "" } : {}),
      };
    });
    persistQueuedTurns(threadId, queuedTurns);
    set((state) => ({ queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } }));
    return true;
  },
  setQueuedTurnStatus: (threadId, queuedTurnId, status, error) => set((state) => {
    const task = state.tasks[threadId];
    if (!task || !task.queuedTurns.some((entry) => entry.id === queuedTurnId)) return state;
    const target = task.queuedTurns.find((entry) => entry.id === queuedTurnId);
    if (status === "queued" && target?.remoteDelivery && target.remoteDelivery.disposition !== "queued") return state;
    if (status === "sending" && target?.editing) return state;
    // Defense in depth: no delivery path may start a timed prompt early.
    if (status === "sending" && target?.deliverAt !== undefined && target.releasedAt === undefined) return state;
    const queuedTurns = task.queuedTurns.map((entry) => entry.id === queuedTurnId
      ? { ...entry, status, ...(error ? { error } : { error: undefined }) }
      : entry);
    persistQueuedTurns(threadId, queuedTurns);
    return { queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } };
  }),
  removeQueuedTurn: (threadId, queuedTurnId) => set((state) => {
    const task = state.tasks[threadId];
    if (!task) {
      const entries = queuedTurnsCache[threadId];
      if (!entries?.some((entry) => entry.id === queuedTurnId && entry.remoteDelivery)) return state;
      persistQueuedTurns(threadId, entries.filter((entry) => entry.id !== queuedTurnId));
      return { queueRevision: state.queueRevision + 1 };
    }
    if (!task || !task.queuedTurns.some((entry) => entry.id === queuedTurnId)) return state;
    const queuedTurns = task.queuedTurns.filter((entry) => entry.id !== queuedTurnId);
    persistQueuedTurns(threadId, queuedTurns);
    return { queueRevision: state.queueRevision + 1, tasks: { ...state.tasks, [threadId]: { ...task, queuedTurns, updatedAt: Date.now() } } };
  }),
  clearUnread: (threadId) => set((state) => state.tasks[threadId] ? { tasks: { ...state.tasks, [threadId]: { ...state.tasks[threadId], unread: false } } } : state),
  removeTask: (threadId) => {
    forgetCursorTurnOwnership(threadId);
    // Clear queued streaming buffers so a pending flush cannot resurrect the
    // deleted thread as a ghost task.
    pendingDeltas.delete(threadId);
    localDeltaRowsWithoutHistory.delete(threadId);
    localTranscriptThreads.delete(threadId);
    locallyHydratedAssistantRows.delete(threadId);
    clearReasoningBuffers(threadId);
    return set((state) => {
      const tasks = { ...state.tasks };
      const statuses = { ...state.statuses };
      const workflowOwners = { ...state.workflowOwners };
      delete tasks[threadId];
      delete statuses[threadId];
      delete workflowOwners[threadId];
      persistQueuedTurns(threadId, []);
      return { tasks, statuses, workflowOwners, parentRuns: withParentRun(state.parentRuns, threadId, null), approvalQueryToken: state.tasks[threadId]?.approvals.length ? {} : state.approvalQueryToken, queueRevision: state.queueRevision + 1, activeThreadId: state.activeThreadId === threadId ? null : state.activeThreadId };
    });
  },
}));

export function resetTaskStore(): void {
  resetCursorTurnOwnershipForTests();
  resetRuntimePerformanceDiagnostics();
  pendingDeltas.clear();
  localDeltaRowsWithoutHistory.clear();
  localTranscriptThreads.clear();
  locallyHydratedAssistantRows.clear();
  pendingReasoningItems.clear();
  reasoningStreams.clear();
  timelineSequence = 0;
  removeStoredValue(USAGE_LEDGER_KEY);
  removeStoredValue(USAGE_HISTORY_KEY);
  resetUsageLedgerCache();
  queuedTurnsCache = {};
  transcriptCacheHighWaterBytes = DEFAULT_TRANSCRIPT_CACHE_HIGH_WATER_BYTES;
  transcriptCacheLowWaterBytes = DEFAULT_TRANSCRIPT_CACHE_LOW_WATER_BYTES;
  removeStoredValue(QUEUED_TURNS_KEY);
  removeStoredValue(PARENT_RUNS_KEY);
  parentRunStopEpochs.clear();
  parentRunRetirements.clear();
  rootTurnEndResolver = null;
  pausedRunFollowUpResolver = null;
  useTaskStore.setState({ activeThreadId: null, tasks: {}, approvalQueryToken: {}, statuses: {}, workflowOwners: {}, parentRuns: {}, queueRevision: 0 });
}
