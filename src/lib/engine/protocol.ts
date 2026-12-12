/**
 * Mythra engine boundary: the one command API and sequenced event stream that
 * the local UI, remote viewers and agent-facing app tools will all use.
 *
 * Desktop prompts, Stop, answers and queue actions use this transport in process. See
 * docs/architecture/backend-split.md for the migration plan. Keep this file
 * free of React, Zustand, Tauri and DOM imports so it can be shared by the
 * renderer, a dedicated engine webview, and a future browser client, and
 * mirrored by Rust serde types without translation.
 *
 * Naming follows the remote LAN protocol (`src/lib/remote/wire.ts`) on
 * purpose. Command `op` strings reuse `RemoteWorkOperation` names, results
 * reuse the `RemoteWorkResult` states, and `EngineThreadFrame` has the same
 * shape as `ThreadFrame` with full-fidelity rows. The remote host keeps its
 * allowlisted projection: it filters engine frames into wire frames field by
 * field, and never forwards an engine object.
 */
import type {
  Activity,
  ChatMessage,
  PendingApproval,
  Provider,
  Thread,
  ThreadReasoning,
} from "../../types";
import type { RemoteWireError, WireExecutionSettings } from "../remote/wire";

export const ENGINE_PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/**
 * Who issued a command. The engine authorizes from this; a client never
 * supplies a path, credential, permission increase or execution folder.
 * Remote origins are filled in by Rust from the TLS-proven device and its
 * current grant, never by the viewer.
 */
export type EngineOrigin =
  | { kind: "ui"; windowLabel: string }
  | { kind: "remote"; device: string; grantRevision: number }
  | { kind: "agent"; bridgeSessionId: string; callerThreadId: string }
  | { kind: "scheduler"; scheduleId: string }
  | { kind: "workflow"; workflowRunId: string }
  | { kind: "system"; reason: string };

/**
 * Every mutation carries an idempotency key. `opSeq` orders one origin's
 * mutations (the remote outbox already requires it); local UI callers may
 * omit it. A repeated `opId` never runs twice, and an outcome the engine
 * cannot confirm is reported as `uncertain`, never silently retried.
 */
export interface EngineOperationIdentity {
  opId: string;
  opSeq?: number;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Where a new thread runs. Mirrors the composer's shared/isolated choice. */
export type EngineExecutionMode = "shared" | "isolated";

export interface ThreadCreateArgs {
  /** Project id from the registry, never a raw path. */
  workspaceId: string;
  provider: Provider;
  model?: string;
  reasoning?: ThreadReasoning;
  permission?: WireExecutionSettings["permission"];
  mode?: EngineExecutionMode;
  /** Optional first prompt. Without it the thread is registered but idle. */
  prompt?: PromptPayload;
}

export interface PromptPayload {
  text: string;
  /** Durable attachment ids already copied into app data. */
  attachmentIds?: string[];
  /** Authored text that may contain skill mentions; formatted evidence is not an invocation source. */
  skillInvocationText?: string;
  /** Literal generated prompts (workflows, schedules) skip skill-mention resolution. */
  resolveSkillMentions?: false;
}

/**
 * Exact target for turn-scoped commands. A command whose target no longer
 * matches the live turn is rejected as `stale_target`, so a late Stop or
 * Steer can never land on a newer turn.
 */
export interface TurnTarget {
  threadId: string;
  turnId: string;
}

/** A draft has no thread yet. A pending start, workflow or parent waiting on
 * children may have a thread but no live provider turn. The private transport
 * also checks the captured run and owner identities before retiring work. */
export type StopTarget = TurnTarget | { threadId: string; startRevision: number } | { draftAttemptId: string };

/**
 * Command catalog. Keys are the wire `op` strings; values are their args.
 * Ops shared with the remote protocol keep its names exactly.
 */
export interface EngineCommandMap {
  // Thread registry
  "thread.create": ThreadCreateArgs;
  "thread.rename": { threadId: string; name: string };
  "thread.archive": { threadId: string };
  "thread.restore": { threadId: string };
  "thread.delete": { threadId: string; confirmed: true };
  "thread.pin": { threadId: string; pinned: boolean };
  "thread.fork": { threadId: string; checkpointId?: string };
  "thread.settings.set": { threadId: string; settings: WireExecutionSettings };
  /** Hydrate a thread's recent window (or an older page) into the engine. */
  "thread.open": { threadId: string; before?: string; limit?: number };
  // Turn lifecycle
  "prompt.send": { threadId: string; prompt: PromptPayload };
  "prompt.steer": { target: TurnTarget; prompt: PromptPayload };
  "prompt.queue": { threadId: string; prompt: PromptPayload; deliverAt?: number };
  "turn.stop": { target: StopTarget; withChildren?: boolean };
  "agent.stop": { rootThreadId: string; childThreadId: string; activationId?: string };
  "approval.answer": { threadId: string; approvalId: string | number; decision: ApprovalDecision };
  "question.answer": { threadId: string; requestId: string | number; answers: QuestionAnswer[] };
  // Queue
  "queue.remove": { threadId: string; queueId: string };
  "queue.retry": { threadId: string; queueId: string };
  "queue.steer": { threadId: string; queueId: string; target: TurnTarget };
}

export type EngineCommandOp = keyof EngineCommandMap;

/**
 * Provider-neutral approval answer. The engine maps it to the provider's own
 * decision values (`approvalChoices.ts`); a client never sends raw RPC.
 */
export type ApprovalDecision =
  | { kind: "accept"; scope?: "once" | "session" }
  | { kind: "decline"; reason?: string }
  | { kind: "cancel" }
  /** Escape hatch for provider-specific choices the UI already renders. */
  | { kind: "provider"; value: Record<string, unknown> };

export interface QuestionAnswer {
  questionId: string;
  /** Secret answers are never echoed into events, journals or audit rows. */
  values: string[];
}

export interface EngineCommand<Op extends EngineCommandOp = EngineCommandOp> extends EngineOperationIdentity {
  op: Op;
  args: EngineCommandMap[Op];
  origin: EngineOrigin;
}

/** Same states as `RemoteWorkResult["state"]`. */
export type EngineCommandState = "accepted" | "queued" | "rejected" | "uncertain";

export interface EngineCommandResult {
  opId: string;
  state: EngineCommandState;
  threadId?: string;
  turnId?: string;
  queuedTurnId?: string;
  messageId?: string;
  /** Engine stream position at which the effect is visible to subscribers. */
  visibleAt?: EngineCursor;
  error?: EngineError;
}

/** Same shape as `RemoteWireError`, so remote errors pass through unchanged. */
export type EngineError = RemoteWireError & { code: EngineErrorCode | string };

export type EngineErrorCode =
  | "forbidden"
  | "stale_target"
  | "thread_unavailable"
  | "host_unavailable"
  | "busy"
  | "unsupported"
  | "invalid_args"
  | "provider_error";

// ---------------------------------------------------------------------------
// Event stream
// ---------------------------------------------------------------------------

/**
 * Streams are independently sequenced. `registry` carries thread-list
 * changes; each `thread:<id>` stream carries that thread's frames. A stream
 * restarts with a new `epoch` whenever its producer cannot guarantee
 * continuity (engine restart, lost history); a client that sees a new epoch
 * must discard local state for that stream and take the snapshot.
 */
export type EngineStreamKey = "registry" | `thread:${string}`;

export interface EngineCursor {
  stream: EngineStreamKey;
  epoch: string;
  seq: number;
}

export interface EngineEventEnvelope<E extends EngineEvent = EngineEvent> {
  stream: EngineStreamKey;
  epoch: string;
  /** Strictly increasing within (stream, epoch), starting at 1. No gaps. */
  seq: number;
  /** Producer wall clock, display only; ordering uses seq. */
  at: number;
  event: E;
}

export type EngineEvent =
  | RegistryEvent
  | ThreadFrameEvent
  | TurnLifecycleEvent
  | EngineAvailabilityEvent;

/** Registry stream. Rows are the full local record; remote projects them. */
export type RegistryEvent =
  | { type: "registry.snapshot"; threads: EngineThreadRow[] }
  | { type: "thread.upserted"; thread: EngineThreadRow }
  | { type: "thread.removed"; threadId: string; reason: "archived" | "deleted" | "unavailable" };

export interface EngineThreadRow {
  thread: Thread;
  /** Logical source project path the thread is grouped under (`kiwi.threadProjects`). */
  projectPath: string | null;
  /** Execution path when the thread runs in an app-managed worktree (`kiwi.threadWorktrees`). */
  worktreePath?: string;
  provider: Provider;
  status: EngineTaskStatus;
  archived: boolean;
  pinned: boolean;
  unread: boolean;
  /** Stopped until someone answers an approval or question. */
  waiting: boolean;
  parentThreadId?: string;
  scheduledCount?: number;
}

/** Same values as `TaskStatus` and `WireTaskStatus`. */
export type EngineTaskStatus = "idle" | "starting" | "running" | "completed" | "interrupted" | "error";

export interface EngineThreadState {
  status: EngineTaskStatus;
  availability: "ready" | "recovering";
  activeTurnId: string | null;
  assistantOutputActive?: boolean;
  workingStartedAt: number | null;
  error: string | null;
}

/**
 * Thread stream. Same structure as the remote `ThreadFrame` so one diff
 * implementation (`src/lib/remote/host/diff.ts`) can produce both, but rows
 * are full-fidelity `ChatMessage`/`Activity` objects for trusted clients.
 */
export interface EngineThreadFrame extends EngineThreadState {
  upsertMessages?: ChatMessage[];
  appendMessageText?: { id: string; text: string }[];
  /** Reasoning deltas are separate so a client can render them differently. */
  appendReasoningText?: { id: string; text: string; source: "summary" | "content" }[];
  removeMessageIds?: string[];
  upsertActivities?: Activity[];
  removeActivityIds?: string[];
  approvals?: EngineApproval[];
  queuedTurns?: EngineQueuedTurn[];
  /** Loading and pagination are optional for clients using the original cursor-only projection. */
  history?: { hasMore: boolean; cursor?: string; loading?: boolean; paginated?: boolean };
  reset?: { messages: ChatMessage[]; activities: Activity[] };
}

export type ThreadFrameEvent =
  | { type: "thread.snapshot"; threadId: string; frame: EngineThreadFrame & { reset: NonNullable<EngineThreadFrame["reset"]> } }
  | { type: "thread.frame"; threadId: string; frame: EngineThreadFrame };

export interface EngineApproval {
  id: string | number;
  threadId: string;
  kind: "command" | "file" | "permissions" | "question" | "settings" | "other";
  method: string;
  /** Provider request params, for the local renderer's existing approval UI. */
  params: PendingApproval["params"];
  receivedAt: number;
}

export interface EngineQueuedTurn {
  id: string;
  text: string;
  status: "queued" | "sending" | "failed";
  createdAt: number;
  deliverAt?: number;
  attachmentNames: string[];
  error?: string;
}

/**
 * Coarse lifecycle markers, also derivable from frames. They exist so agent
 * tools and schedulers can wait on "turn finished" without diffing rows.
 */
export type TurnLifecycleEvent =
  | { type: "turn.started"; threadId: string; turnId: string; provider: Provider; origin: EngineOrigin["kind"] }
  | { type: "turn.completed"; threadId: string; turnId: string; status: "completed" | "interrupted" | "failed"; durationMs?: number };

export type EngineAvailabilityEvent =
  /** The engine lost provider ownership or is replaying; do not show confident idle. */
  | { type: "engine.recovering"; reason: string }
  | { type: "engine.ready"; protocolVersion: number };

// ---------------------------------------------------------------------------
// Subscription and transport
// ---------------------------------------------------------------------------

export interface EngineSubscribeRequest {
  stream: EngineStreamKey;
  /** Resume point. Omit, or send a stale epoch, to receive a snapshot. */
  after?: { epoch: string; seq: number };
}

export interface EngineSubscribeResult {
  epoch: string;
  /** Sequence of the snapshot (or of the last replayed event). */
  seq: number;
  /** Present when the client had no valid resume point. */
  snapshot?: RegistryEvent & { type: "registry.snapshot" } | ThreadFrameEvent & { type: "thread.snapshot" };
  /** Replayed events after the client's resume point, when still retained. */
  replay?: EngineEventEnvelope[];
}

/**
 * What every client talks to. The first implementation wraps the current
 * renderer (task store + turn runner) in-process; later ones relay through
 * Rust to a dedicated engine webview, a LAN link, or a WebSocket.
 */
export interface EngineTransport {
  command<Op extends EngineCommandOp>(command: EngineCommand<Op>): Promise<EngineCommandResult>;
  subscribe(request: EngineSubscribeRequest, onEvent: (event: EngineEventEnvelope) => void): Promise<{ result: EngineSubscribeResult; unsubscribe: () => void }>;
}


// ---------------------------------------------------------------------------
// Ports between engine modules (first-wave contract)
// ---------------------------------------------------------------------------

/**
 * Implemented by the thread registry (`src/lib/engine/threadRegistry.ts`) and
 * consumed by the transport's `registry` stream. Rows come out in registry
 * order; `subscribe` delivers changes after the snapshot it pairs with.
 */
export interface EngineRegistrySource {
  rows(): EngineThreadRow[];
  subscribe(listener: (change: Exclude<RegistryEvent, { type: "registry.snapshot" }>) => void): () => void;
}

export interface EngineCommandContext extends EngineOperationIdentity {
  origin: EngineOrigin;
}

export type EngineCommandHandler<Op extends EngineCommandOp> = (
  args: EngineCommandMap[Op],
  context: EngineCommandContext,
) => Promise<EngineCommandResult>;

/**
 * Whoever currently owns thread logic registers handlers. Until an op has a
 * handler the transport answers `rejected` with code `unsupported`, so the
 * API can ship before every command is wired.
 */
export type EngineCommandHandlers = { [Op in EngineCommandOp]?: EngineCommandHandler<Op> };

/**
 * Native provider-event journal position, added by Rust to each Claude and
 * Cursor event envelope (`journalEpoch`, `journalSeq`). The epoch changes
 * whenever the native process restarts, so a sequence number is only
 * comparable within one epoch.
 */
export interface ProviderJournalPosition {
  journalEpoch: string;
  journalSeq: number;
}
