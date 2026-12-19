// The engine's ports: everything with I/O or a clock is injected, so the actors and the command bus
// run the same against the scripted fake provider and temp repos as against real providers.
import type { DiffSummary as GitDiffSummary } from "@mythra/git";
import type {
  AccessLevel,
  CommandName,
  Delivery,
  IdKind,
  IdOf,
  ModelInfo,
  Principal,
  ProviderId,
  ProviderInfo,
  QueryName,
  RequestAnswer,
  RequestId,
  SnapshotId,
  SubagentLimits,
  ThreadId,
  TurnId,
  TurnOrigin,
  TurnStatus,
} from "@mythra/protocol";
import type { McpServerConfig, ProviderSession, SessionEvent } from "@mythra/provider-kit";
import type { VerifiedProcess } from "../lifecycle/lease.ts";
import type { Tx } from "./tx.ts";

export type { VerifiedProcess };

export interface ClockPort {
  now(): number;
  /** Arms a one-shot timer; returns its cancel function. */
  setTimer(ms: number, fn: () => void): () => void;
}

export interface IdPort {
  next<K extends IdKind>(kind: K): IdOf<K>;
}

export interface EngineNotification {
  kind: "request" | "deliveryUnknown" | "turnEnded";
  threadId: ThreadId;
  title: string;
  body: string;
}

/** OS notifications (the shell shows them). Fire and forget. */
export interface NotifyPort {
  notify(n: EngineNotification): void;
}

export interface OpenSessionRequest {
  threadId: ThreadId;
  provider: ProviderId;
  model: string;
  effort: string | null;
  permissionMode: string;
  cwd: string;
  /** The provider-native session to resume; used only for resume, never as identity. */
  resumeSessionId?: string;
  /** The runtime generation this session will carry. */
  generation: number;
  /** Mythra's `/mcp` server for this session (per-session bearer token in its headers). */
  mcpServers?: McpServerConfig[];
  /** Blocks appended to the provider's instructions (sub-agent tool guidance). */
  instructions?: string[];
  onSessionEvent(e: SessionEvent): void;
}

export interface OpenedSession {
  session: ProviderSession;
  /** The provider's process, verified by pid + start time + exe path (lease quarantine, L7). */
  process?: VerifiedProcess;
}

/** The installed providers, behind the adapter interface. The engine never names a provider. */
export interface ProviderPort {
  /** Status, auth source and capabilities as last detected; null when the provider is unknown. */
  info(provider: ProviderId): ProviderInfo | null;
  /** Opens (or resumes) a session. Throws a ProviderError with a definite code. */
  open(req: OpenSessionRequest): Promise<OpenedSession>;
  models?(provider: ProviderId): Promise<ModelInfo[]>;
}

/** Process verification and tree kill (packages/exec, through mythra-spawn). Never by name. */
export interface ExecPort {
  isAlive(p: VerifiedProcess): Promise<boolean>;
  killTree(p: VerifiedProcess): Promise<void>;
}

export interface RepoProbe {
  kind: "git" | "folder";
  /** The work tree's top for a repository, else the folder itself (real path). */
  root: string;
}

export interface GitPort {
  /** The physical path, junctions and symlinks resolved: the checkout lease identity. */
  realPath(path: string): Promise<string>;
  probe(path: string): Promise<RepoProbe>;
  createWorktree(o: {
    repo: string;
    root: string;
    slug: string;
    base: string;
  }): Promise<{ path: string; branch: string; baseCommit: string }>;
  /**
   * A new managed worktree holding `from`'s current snapshot (tracked, staged and non-ignored
   * untracked files): a worktree child that starts from its parent's uncommitted edits.
   */
  forkWorktree?(o: {
    repo: string;
    root: string;
    slug: string;
    from: string;
  }): Promise<{ path: string; branch: string; baseCommit: string; snapshotRef: string }>;
  /** Hashes the working tree (tracked + non-ignored untracked) and pins it under a private ref. */
  snapshot(path: string, scope: string): Promise<{ head: string | null; tree: string }>;
  /** The working tree's tree id right now, without pinning it. */
  liveTree(path: string): Promise<string>;
  diff(path: string, fromTree: string, toTree: string): Promise<GitDiffSummary>;
  filePatch(
    path: string,
    fromTree: string,
    toTree: string,
    file: string,
    contextLines: number,
  ): Promise<{ patch: string; truncated: boolean; binary: boolean }>;
}

/** A command routed to a feature port. The port fills `tx`; the bus commits it with the receipt. */
export interface CommandCall {
  principal: Principal;
  method: CommandName;
  args: unknown;
  expectRev: number | undefined;
  commandId: string;
  at: string;
}

/**
 * A feature this item doesn't build (checks, Run, terminal, voice, usage, attempts, handoff, relay,
 * host actions, engine control). Every method is optional; a missing one answers
 * CAPABILITY_UNSUPPORTED.
 */
export interface FeaturePort {
  command?(call: CommandCall, tx: Tx): Promise<unknown>;
  query?(method: QueryName, params: unknown): Promise<unknown>;
}

export interface TurnEndedEvent {
  threadId: ThreadId;
  turnId: TurnId;
  status: TurnStatus;
  accepted: boolean;
  gitCheckout: boolean;
  startSnapshotId?: SnapshotId;
  endSnapshotId?: SnapshotId;
}

/** Receipts and post-run checks (§2.1 steps 6–7) hook in here. */
export interface TurnEndHooks {
  turnEnded?(e: TurnEndedEvent): void;
}

/** A turn's status or delivery changed (after commit). */
export interface TurnChangedEvent {
  threadId: ThreadId;
  turnId: TurnId;
  origin: TurnOrigin;
  status: TurnStatus;
  delivery: Delivery;
  isChild: boolean;
  generation: number;
}

/** Who a provider session is, when the engine opens it: what its `/mcp` credential binds. */
export interface AgentSessionProfile {
  threadId: ThreadId;
  provider: ProviderId;
  generation: number;
  /** Top level is 0. */
  depth: number;
  maxDepth: number;
  /** The thread's access level when the session opened: the ceiling for its children. */
  ceiling: AccessLevel;
}

/** What a session gets from the `/mcp` server; `release` revokes its credential. */
export interface AgentSessionTools {
  mcpServers: McpServerConfig[];
  instructions: string[];
  release(): void;
}

/** The engine's `/mcp` server (apps/engine). Null: the session opens without Mythra's tools. */
export interface AgentToolsPort {
  sessionOpening(p: AgentSessionProfile): AgentSessionTools | null;
}

/** Effective per-project agent settings (packages/project-config); only `subagents` is read here. */
export interface AgentConfigPort {
  subagents(projectPath: string): Promise<SubagentLimits>;
}

/** Managed sub-agents (subagents.md); core's `delegation/` implements it. */
export interface DelegationPort extends FeaturePort {
  /** Any turn's status or delivery changed: child task status, and wake acceptance. */
  turnChanged?(e: TurnChangedEvent): void;
  /** A child thread's turn ended (§2.1 step 4). */
  childTurnEnded?(e: TurnEndedEvent): void;
  /** A user Stop on a running turn: stop its descendants (C8, I-C2). */
  cascadeStop?(e: { threadId: ThreadId; turnId: TurnId }): void;
  /** A `childLaunch` request was claimed and answered by the engine (R3 + R6). */
  launchAnswered?(e: { requestId: RequestId; answer: RequestAnswer }): void;
}

export interface FeaturePorts {
  checks: FeaturePort & TurnEndHooks;
  receipts: FeaturePort & TurnEndHooks;
  runSessions: FeaturePort;
  terminal: FeaturePort;
  voice: FeaturePort;
  usage: FeaturePort;
  handoff: FeaturePort;
  relay: FeaturePort;
  host: FeaturePort;
  engineControl: FeaturePort;
  delegation: DelegationPort;
}

export interface EnginePorts {
  providers: ProviderPort;
  git: GitPort;
  exec: ExecPort;
  clock: ClockPort;
  ids: IdPort;
  notify: NotifyPort;
  features: FeaturePorts;
  /** Mythra's `/mcp` tools for each provider session; absent in tests that don't need them. */
  agentTools?: AgentToolsPort;
  agentConfig?: AgentConfigPort;
}
