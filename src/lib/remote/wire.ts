import type { WireResourceResult } from "./wire-resources";
export type * from "./wire-resources";
import type { StudioResult, ProjectNavigationResult } from "./wire-studio";
/** Phase 2 protocol. These are allowlists, never serialized local store objects. */
import type { DeviceGrant } from "./types";

export type WireProvider = "openai" | "openai_custom" | "openrouter" | "lmstudio" | "claude" | "cursor";
export type WireTaskStatus = "idle" | "starting" | "running" | "completed" | "interrupted" | "error";
export type WireTurnStatus = "inProgress" | "completed" | "interrupted" | "failed";
export type WireAvailability = "ready" | "recovering";

export interface WireWorkspace { id: string; name: string; isChat: boolean; pinned?: boolean; scheduled?: { newConversations: number; threadPrompts: number } }
export interface WireThread {
  id: string; workspaceId: string; provider: WireProvider; title: string;
  preview: string; updatedAt: number; status: WireTaskStatus;
  archived?: boolean; child?: boolean; parentThreadId?: string; pinned?: boolean; unread?: boolean;
  /** Stopped until someone answers an approval or question. */
  waiting?: boolean;
  /** Prompts timed for later in this thread. */
  scheduled?: number;
}
export interface WireQuestion {
  id: string; title: string; secret: boolean; options: string[];
  answered: boolean;
  /** Secret answers are represented only by a redacted marker. */
  answers?: string[];
}
export interface WireMessage {
  id: string; order: number; role: "user" | "assistant"; text: string;
  turnId: string | null; streaming: boolean; turnStatus: WireTurnStatus | null;
  phase?: "commentary" | "final";
  turnDurationMs?: number;
  provenance?: "mythra-notice";
  steerStatus?: "sending" | "accepted" | "queued" | "read" | "unconfirmed";
  attachmentNames?: string[];
  /** Positions in the message's attachments that hold an image to ask for. */
  attachmentImages?: number[];
  questions?: WireQuestion[];
  truncated?: boolean;
}
export interface WireActivity {
  id: string; order: number;
  projectCheck?: { status: "passed" | "failed" | "error" | "cancelled"; exitCode: number | null };
  kind: "command" | "file" | "reasoning" | "agent" | "warning" | "compaction";
  title: string; detail?: string; status: string | null;
  /** A shortened reasoning row's newest text, taken from the host's original
   * before shortening, so the viewer's live line shows the latest thought. */
  thought?: string;
  turnId: string | null; turnStatus: WireTurnStatus | null;
  workType?: "research" | "files" | "commands";
  turnDurationMs?: number;
  itemCount?: number;
  agent?: { action: "spawn" | "sendInput" | "resume" | "wait" | "close" | "status";
    provider?: WireProvider; model?: string; count?: number };
  truncated?: boolean;
}
export interface WireApproval {
  id: string;
  kind: "command" | "file" | "permissions" | "question" | "settings" | "other";
  summary: string;
  hostOnly: true;
}
export interface WireQueuedTurn {
  id: string; text: string; status: "queued" | "sending" | "failed";
  createdAt: number; attachmentNames: string[]; truncated?: boolean;
}
export interface WireHistory { hasMore: boolean; cursor?: string }
export interface WireThreadState {
  status: WireTaskStatus;
  availability: WireAvailability;
  activeTurnId: string | null;
  /** Host runtime phase used to refresh Steer controls within the same turn. */
  assistantOutputActive?: boolean;
  workingStartedAt: number | null;
  error: string | null;
}
export interface ThreadSnapshot extends WireThreadState {
  messages: WireMessage[]; activities: WireActivity[];
  approvals: WireApproval[]; queuedTurns: WireQueuedTurn[]; history: WireHistory;
}
export interface ThreadFrame extends WireThreadState {
  upsertMessages?: WireMessage[];
  appendMessageText?: { id: string; text: string }[];
  removeMessageIds?: string[];
  upsertActivities?: WireActivity[];
  removeActivityIds?: string[];
  approvals?: WireApproval[];
  queuedTurns?: WireQueuedTurn[];
  history?: WireHistory;
  reset?: { messages: WireMessage[]; activities: WireActivity[] };
}
export interface ThreadReadResult {
  messages: WireMessage[]; activities: WireActivity[]; history: WireHistory;
}
export interface WorkspacesListResult { workspaces: WireWorkspace[] }
export interface ThreadsListResult { threads: WireThread[]; cursor?: string }
/** Renderer -> Rust. Rust registers the subscriber at this exact boundary. */
export interface HostTimelineSubscribeResult { epoch: string; seq: number; snapshot?: ThreadSnapshot }
/** Rust -> viewer. Replay frames are supplied by Rust, not by the host renderer. */
export interface TimelineSubscribeResult extends HostTimelineSubscribeResult { frames?: { seq: number; frame: ThreadFrame }[] }
export interface ThreadsListArgs { workspaceId: string; cursor?: string; limit?: number }
export interface TimelineReadArgs { threadId: string; before?: string; limit?: number }
export interface TimelineSubscribeArgs { threadId: string; epoch?: string; afterSeq?: number; needSnapshot?: boolean }
export interface WireInboxEntry {
  workspace: WireWorkspace;
  thread: WireThread;
  kind: import("../activityKinds").ActivityKind;
}
export interface ActivityListResult { entries: WireInboxEntry[]; limited: boolean }
export type HostViewOperation = "workspaces.list" | "activity.list" | "threads.list" | "timeline.read" | "timeline.subscribe";
export interface RemoteWireError { code: string; message: string }
export interface HostRequest {
  requestId: string; generation: number; device: string; grant: DeviceGrant;
  op: string; args: unknown;
  /** Present only after Rust has durably claimed a mutating operation. */
  opId?: string;
  opSeq?: number;
}
export interface HostAttachResult { generation: number }
export interface HostLeaseCheck { generation: number }
export interface HostTick { tickId: number; generation: number }
export interface HostSubscribers { generation: number; threadId: string; count: number }
export interface HostPublish {
  generation: number; threadId: string; epoch: string; frames: { seq: number; frame: ThreadFrame }[];
}
export interface HostResponse {
  generation: number; requestId: string;
  result?: WireResourceResult | WorkspacesListResult | ActivityListResult | ThreadsListResult | ThreadReadResult | HostTimelineSubscribeResult | RemoteWorkResult | WireWorkCapabilities | HostContextResult | FilesSearchResult | WireParityReadResult | StudioResult | ProjectNavigationResult | WireDomainReadResult;
  error?: RemoteWireError;
}
export interface RemoteViewerFrame { device: string; threadId: string; epoch: string; seq: number; frame: ThreadFrame }
export interface RemoteViewerState { device: string; threadId: string; state: "live" | "recovering" | "stale" | "removed" }

/** Leave room below the 2 MiB transport ceiling for bridge and TLS envelopes. */
export const REMOTE_WINDOW_BYTES = 512 * 1024;
export const REMOTE_RESULT_BYTES = 1024 * 1024;
export const REMOTE_MAX_ROWS = 200;
export const REMOTE_DEFAULT_ROWS = 80;
export const REMOTE_GRACE_MS = 120_000;

// Phase 3 is separate from the presentation-only Phase 2 timeline shapes.
export type RemoteWorkOperation = "draft.settings.set" | "prompt.cancel" | "prompt.send" | "prompt.steer" | "prompt.queue" | "turn.stop" | "approval.answer" | "question.answer"
  | "thread.settings.set" | RemoteRowOperation | ParityMutationOperation;
export interface RemoteOperationIdentity { device: string; opId: string; opSeq: number }
export interface RemoteWorkResult {
  opId: string;
  state: "accepted" | "queued" | "rejected" | "uncertain";
  threadId?: string; turnId?: string; queuedTurnId?: string; messageId?: string; attemptId?: string;
  workspaceId?: string;
  workflowRunId?: string; editHandle?: string; processHandle?: string;
  /** projects.instructionFiles.save|create: the saved file (project-relative) and its new revision. */
  instructionPath?: string; instructionRevision?: string; instructionStatus?: "ready" | "empty";
  terminalId?: string; output?: string;
  draftHandle?: string; startTarget?: string; settings?: WireExecutionSettings;
  error?: RemoteWireError;
}
export interface WireWorkTarget { handle: string; kind: "turn" | "start" | "parent" | "approval" | "question" }
export interface WireWorkApproval {
  target: WireWorkTarget; summary: string; canAllowOnce: boolean; canDeny: boolean;
  questions?: WireQuestion[];
}
export interface WireWorkCapabilities {
  threadId: string; provider: WireProvider; canSend: boolean; canQueue: boolean; canSteer: boolean;
  stop?: WireWorkTarget; steer?: WireWorkTarget; approvals: WireWorkApproval[];
}

// Same-app host context: explicit public fields, never AppSettings, raw model
// configuration, native paths, account records, tool inputs or credentials.
export type WireEffort = "default" | "low" | "medium" | "high" | "xhigh" | "max";
export interface WireHostModel { id: string; name: string; efforts: WireEffort[]; defaultEffort?: WireEffort }
export interface WireHostProvider { id: WireProvider; name: string; ready: boolean; models: WireHostModel[] }
export interface WireHostSkill { id: string; name: string; description: string; enabled: boolean }
export interface WireHostWorkflow { id: string; name: string; description: string }
export interface WireHostUsage {
  totalTokens: number; inputTokens: number; outputTokens: number; cachedInputTokens: number;
  reasoningOutputTokens: number; contextTokens?: number; contextWindow?: number;
}
export interface WireRemoteCapabilities {
  fullAccess: boolean; gitWrite: boolean; checkpointRestore: boolean; terminal: boolean;
  /** Absent native/older grant fields are always treated as false. */
  manageProjects: boolean;
}
export interface HostContextArgs { workspaceId: string; threadId?: string }
export interface HostContextResult {
  execution?: WireExecutionSettings;
  /** Present when the host's contextual mutation adapter supplies revisions. */
  revision?: string;
  workspaceId: string; threadId?: string; providers: WireHostProvider[];
  selected: { provider: WireProvider; model: string; effort: WireEffort };
  saved?: { model?: string; effort?: WireEffort };
  skills: WireHostSkill[]; workflows: WireHostWorkflow[];
  run?: { command: string; setupCommand?: string; label?: string };
  check?: { command: string }; usage: WireHostUsage | null;
  discovery?: { provider: WireProvider; model: string; effort: WireEffort; fast: boolean };
  capabilities: WireRemoteCapabilities; truncated: boolean;
}
export interface FilesSearchArgs { workspaceId: string; threadId?: string; query: string }
export interface FilesSearchResult {
  /** Paths are project-relative display/mention text only, never native roots. */
  files: { id: string; name: string; relativePath: string }[]; truncated: boolean;
}
export interface ThreadSettingsSetArgs {
  opId: string; opSeq: number; threadId: string; model?: string; effort?: WireEffort; provider?: WireProvider;
  permission?: "read-only" | "ask" | "full"; serviceTier?: "standard" | "fast" | null; subagents?: WireSubagents;
}
export interface WireCrewTarget {
  id: string; provider: WireProvider; model: string; label: string; description: string; enabled: boolean;
  reasoningMode: "inherit" | "fixed" | "agent"; reasoningEffort: WireEffort; reasoningMaxEffort: WireEffort; autoCompactTokens?: number;
}
/**
 * The Mythra Code Automatic-mode limit, reported by hosts that keep it apart
 * from the native limit. Older hosts omit it; viewers then only describe the
 * limit. Read-only: a viewer changes it with `setAutomaticMaxConcurrent`.
 */
export interface WireAutomaticLimit {
  /** What the conversation's next message runs with. */
  value: number;
  /** Where `value` comes from: the conversation itself, its project or the app. */
  source: "thread" | "project" | "app";
  /** The limit its last run registered, when that differs from `value`. */
  lastRun?: number;
  /** Why it can't be changed here right now. */
  locked?: "busy" | "child" | "crews";
}
export interface WireSubagents {
  /** Kept for older viewers and hosts: the native limit, or a captured crew's. */
  enabled: boolean; engine: "mythra" | "native"; maxConcurrent: number; autoCompactTokens?: number;
  automaticLimit?: WireAutomaticLimit;
  /** A viewer's change to the conversation's own Automatic limit; null returns it to the default. Only sent to hosts that report `automaticLimit`. */
  setAutomaticMaxConcurrent?: number | null;
  /** Who the Mythra engine may delegate to. Checked against the host's own catalog. */
  crew?: WireCrewTarget[];
  nativeOptions?: { claude?: { model?: string; autoCompactTokens?: number }; codex?: { model?: string; reasoningEffort?: WireEffort; autoCompactTokens?: number } };
}
export interface WireExecutionSettings {
  provider?: WireProvider; model?: string; effort?: WireEffort; permission?: "read-only" | "ask" | "full";
  serviceTier?: "standard" | "fast" | null; subagents?: WireSubagents; isolated?: boolean;
  /** Why a new draft here can't use an isolated worktree. Absent when it can, or when the host doesn't know yet. */
  isolationBlocked?: "repository" | "root" | "commit" | "terminal";
  /** Host-confirmed eligibility for a NEW isolated draft; not a saved thread's checkout mode. */
  canCreateIsolated?: boolean;
  /** A saved thread's crew. A draft carries it in `subagents.crew`. */
  crew?: WireCrewTarget[];
}
export interface DraftSettingsSetArgs extends WireExecutionSettings { opId: string; opSeq: number; workspaceId: string; draftHandle?: string; handoffHandle?: string }
/** Formatted evidence is not an invocation source. Persist this authored source
 * with the outbox entry, including empty string for feedback-only prompts. */
export interface RemotePromptArgs {
  opId: string; opSeq: number; text: string; threadId?: string; workspaceId?: string;
  draftHandle?: string; attachmentIds?: string[]; skillInvocationText?: string;
  target?: string;
}
export interface PromptCancelArgs { opId: string; opSeq: number; workspaceId: string; startTarget: string }
export type RemoteRowOperation = "thread.rename" | "thread.archive" | "thread.restore" | "thread.delete" | "thread.pin" | "thread.fork"
  | "projects.pin" | "projects.remove" | "projects.reorder";
export interface ThreadRenameArgs { opId: string; opSeq: number; threadId: string; name: string }
export interface ThreadRowArgs { opId: string; opSeq: number; threadId: string }
/** Host resolves this checkpoint to its own saved turn; no paths or RPC parameters. */
export interface ThreadForkArgs extends ThreadRowArgs { checkpointId?: string }
export interface ThreadDeleteArgs extends ThreadRowArgs { confirmed: true }
export interface ThreadPinArgs extends ThreadRowArgs { pinned: boolean }
export interface ProjectRowArgs { opId: string; opSeq: number; workspaceId: string }
export interface ProjectRemoveArgs extends ProjectRowArgs { confirmed: true }
export interface ProjectPinArgs extends ProjectRowArgs { pinned: boolean }
export interface ProjectReorderArgs extends ProjectRowArgs { relativeTo: string; position: "before" | "after" }

/** Digest is returned by workflows.view, never computed by the viewer. */
export interface WorkflowStartArgs { opId: string; opSeq: number; workspaceId: string; threadId?: string; revision: string; workflowId: string; digest?: string; variables?: Record<string, string>; userPrompt?: string }

/** Extended non-Studio parity operations. All mutations are journaled. */
export type ParityReadOperation = "queue.read" | "schedules.read" | "workflows.list" | "workflows.read"
  | "projects.settings.read" | "projects.instructionFiles.read" | "projects.instructionFiles.readFile" | "models.list" | "models.refresh" | "models.search"
  | "skills.list" | "skills.read" | "skills.analyze" | "usage.account.read" | "usage.account.refresh"
  | "threads.search" | "threads.archived" | "parent.read" | "thread.handoff.read" | "run.status" | "checks.read" | "checks.status"
  | "discovery.run.status" | "discovery.check.status";
export type ParityMutationOperation = "queue.edit.begin" | "queue.edit.finish" | "queue.retry" | "queue.steer" | "queue.remove"
  | "prompt.schedule" | "prompt.scheduleNew" | "schedules.edit" | "schedules.reschedule" | "schedules.release" | "schedules.remove"
  | "thread.pullRequest.set" | "thread.compact" | "thread.rollback" | "thread.handoff.prepare" | "thread.handoff.send" | "parent.continue" | "parent.dismiss"
  | "thread.archiveMany" | "thread.deleteMany" | "workflows.start" | "workflows.stop"
  | "projects.settings.set" | "projects.instructionFiles.save" | "projects.instructionFiles.create"
  | "projects.run.set" | "projects.check.set" | "run.start" | "run.stop" | "checks.start" | "checks.stop"
  | "discovery.run.start" | "discovery.run.stop" | "discovery.check.start" | "discovery.check.stop" | "discovery.settings.set"
  | "checkpoint.accept" | "agents.stop" | "agents.accept" | "agents.replace" | "actions.run" | "review.start" | "git.suggestCommit";
export type HostParityOperation = ParityReadOperation | ParityMutationOperation;
/** Host-generated resource revision; never a timestamp supplied as authority. */
export interface ParityTarget { workspaceId: string; threadId?: string }
export interface ParityMutationArgs extends ParityTarget { opId: string; opSeq: number; revision: string }
export interface QueueMutationArgs extends ParityMutationArgs {
  threadId: string; queueId: string; editHandle?: string; text?: string; cancel?: true; target?: string;
}
/** A new scheduled prompt uses a host-owned draft token, never provider options. */
export interface PromptScheduleNewArgs extends ParityMutationArgs { text: string; deliverAt: number; draftHandle?: string }
export interface ProviderHandoffReadArgs extends ParityTarget { threadId: string; provider: WireProvider }
export interface WorkflowStartArgs extends ParityMutationArgs { workflowId: string; variables?: Record<string, string>; userPrompt?: string }
export interface WorkflowStopArgs extends ParityMutationArgs { workflowId: string; runId: string }
/** Instruction-file family, the same `provider` the native commands take. */
export type WireInstructionFamily = "codex" | "claude";
/** Project-relative instruction file path; the host resolves it against the
 * workspace's own folder. Host absolute paths never cross the wire. */
export type WireInstructionFilePath = "AGENTS.md" | "AGENTS.override.md" | "CLAUDE.md" | ".claude/CLAUDE.md" | "CLAUDE.local.md";
/** Revision-checked replace of an existing project instruction file. */
export interface InstructionFileSaveArgs extends ParityMutationArgs {
  provider: WireInstructionFamily; path: WireInstructionFilePath; content: string; expectedRevision: string;
}
/** Exclusive create of AGENTS.md, CLAUDE.md or CLAUDE.local.md. */
export interface InstructionFileCreateArgs extends ParityMutationArgs {
  provider: WireInstructionFamily; path: WireInstructionFilePath; content: string;
}
/** Shared allowlisted records for contextual controls, never raw persisted state. */
export interface WireParityRow {
  id: string; name?: string; description?: string; text?: string; status?: string; handoffHandle?: string;
  provider?: WireProvider; model?: string; effort?: WireEffort;
  threadId?: string; parentThreadId?: string; runId?: string; queueId?: string;
  enabled?: boolean; pinned?: boolean; archived?: boolean; editing?: boolean;
  createdAt?: number; updatedAt?: number; deliverAt?: number; value?: number; limit?: number;
  command?: string; setupCommand?: string; prompt?: string; mode?: string;
  /** projects.instructionFiles.read: family, project-relative path, file text
   * (up to 128 KB) and the opaque revision a save must quote. */
  family?: WireInstructionFamily; path?: string; content?: string; fileRevision?: string;
  variables?: { id: string; label: string; required: boolean; default?: string }[];
  steps?: { id: string; type: "agent" | "command" | "wait"; name: string; prompt?: string; command?: string; provider?: WireProvider; model?: string }[];
}
export interface WireParityReadResult { revision: string; rows: WireParityRow[]; cursor?: string; truncated: boolean; timezone?: string; /** skills.analyze only: full graph with host-neutral /host-skills/ paths. */ report?: unknown }

// Domain presentation is deliberately separate from host filesystem records.
export type NativeTerminalOperation = "terminal.open" | "terminal.write" | "terminal.resize" | "terminal.close";
export interface TerminalOpenArgs { opId: string; opSeq: number; workspaceId: string; threadId?: string; command: string; columns: number; rows: number }
/** Studio uses one shared presentation contract and one opaque-handle namespace. */
export type WireDomainReadResult = import("./wire-studio").CheckpointListResult | import("./wire-studio").WorktreeStatusResult
  | import("./wire-studio").RevertPreviewResult;

/** Native session inventory. Host paths, process ids and runtime instances are omitted. */
export interface RemoteTerminalStatus {
  terminalId: string; command: string; startedAt: number; running: boolean; state: string;
  exitCode: number | null; elapsedMs: number; owned: boolean; attachable: boolean; seq: number; threadId?: string;
}
export interface RemoteTerminalOutput extends RemoteTerminalStatus {
  deltaBase64: string; cursor: number; truncated: boolean; hasMore: boolean; finished?: boolean;
}
export interface RemoteTerminalList { terminals: RemoteTerminalStatus[]; truncated: boolean }
export interface WireQueuedSteer {
  messageId: string | null; turnId: string | null; runtimeId: string | null;
  status: "sending" | "accepted" | "queued" | "read" | "unconfirmed";
  deliveryRequested: boolean; canDeliver: boolean;
}
export interface RemoteSteerList { threadId: string; steers: WireQueuedSteer[]; truncated: boolean }
