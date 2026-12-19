// The engine's ports: everything with I/O or a clock is injected, so the actors and the command bus
// run the same against the scripted fake provider and temp repos as against real providers.
import type { DiffSummary as GitDiffSummary } from "@mythra/git";
import type {
  Billing,
  Checkout,
  CheckoutLease,
  CheckRunId,
  CommandName,
  HostId,
  IdKind,
  IdOf,
  ModelInfo,
  Principal,
  ProjectId,
  ProviderId,
  ProviderInfo,
  QueryName,
  RequestAnswer,
  RequestId,
  SnapshotId,
  StreamName,
  ThreadId,
  TopicRef,
  TurnId,
  TurnStatus,
} from "@mythra/protocol";
import type { ProviderSession, SessionEvent } from "@mythra/provider-kit";
import type { VerifiedProcess } from "../lifecycle/lease.ts";
import type { Store } from "../store/store.ts";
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
  /**
   * Absent for a session outside any thread (the Find run command's read-only pass): nothing that
   * belongs to a thread, such as Mythra's agent tools, is injected into it.
   */
  threadId?: ThreadId;
  provider: ProviderId;
  model: string;
  effort: string | null;
  permissionMode: string;
  cwd: string;
  /** The provider-native session to resume; used only for resume, never as identity. */
  resumeSessionId?: string;
  /** Instruction blocks the provider can't load itself (Relay's injected layer, D1). */
  instructions?: string[];
  /** Skill folders the provider doesn't scan itself. */
  skillRoots?: string[];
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
  /** What `prepare` returned for this call, if the port has one. */
  prepared?: unknown;
}

/** A feature port's snapshot of a topic core doesn't read itself (`output`, `usage`, `relay`). */
export interface FeatureTopicRead {
  snapshot: unknown;
  /** The route keys its deltas are published on, e.g. `output:<id>`. */
  interest: string[];
}

/**
 * A lease change a feature asks for on a thread's checkout (lifecycle.md §6). A check run is an
 * exclusive writer (K2, released at K6-K10); Run sessions and terminals are shared holders (S1,
 * S7) that never block writers; a Git op that would pull the checkout away (`remove`) is refused
 * while shared holders are there.
 */
export type FeatureLeaseOp =
  | { type: "acquireCheck"; checkRunId: CheckRunId }
  | { type: "release"; holderId: string }
  | { type: "sharedAcquire" | "sharedRelease"; kind: "runSession" | "terminal" }
  | { type: "acquireGitOp"; op: "keep" | "handoff" | "remove" | "land"; opId: string };

export interface FeatureLeaseRequest {
  threadId: ThreadId;
  op: FeatureLeaseOp;
  /**
   * Rows to commit in the same transaction as the lease change, only when it succeeds. It may run
   * again on a lost revision race, so it must only build `tx`.
   */
  write?(tx: Tx, at: string, checkout: Checkout): void;
}

export type FeatureLeaseReply =
  | { ok: true; checkout: Checkout; lease: CheckoutLease }
  /**
   * Never waits. `noCheckout`: no resolved checkout to lease. `turnActive`: the thread has a
   * non-terminal turn (I-K3). `busy`: another writer or a quarantine holds it (`lease` says who).
   */
  | { ok: false; reason: "noCheckout" | "turnActive" | "busy"; lease: CheckoutLease | null };

/**
 * What the engine hands a feature port once it exists, so the port can write and publish outside a
 * command (process output, a Run session exiting, a Relay folder change).
 */
export interface FeatureHost {
  readonly store: Store;
  readonly hostId: HostId;
  readonly ports: EnginePorts;
  /** Commits a transaction the feature built; its changes publish after commit, then its hooks run. */
  commit(tx: Tx): Promise<void>;
  /**
   * For a feature command guarded by the settings revision (`limits.set`): checks `expectRev`
   * (REVISION_CONFLICT) and bumps the revision in `tx`, publishing settings like core does.
   */
  touchSettings(tx: Tx, expectRev: number | undefined, at: string): Promise<void>;
  /**
   * Changes the lease of a thread's checkout in that thread's actor, so it serializes with turn
   * dispatch. A release that frees the lease wakes the turns waiting for it.
   */
  lease(req: FeatureLeaseRequest): Promise<FeatureLeaseReply>;
  log(message: string, err?: unknown): void;
}

/**
 * A feature outside the thread lifecycle (checks, Run, terminal, voice, usage, attempts, handoff,
 * relay, host actions, engine control). Every method is optional; a missing one answers
 * CAPABILITY_UNSUPPORTED.
 */
export interface FeaturePort {
  /**
   * Slow, read-only or idempotent work for a command (an upstream request, a helper script), run
   * before the command enters the global lane so it never blocks other commands. A duplicate of an
   * applied command never reaches it.
   */
  prepare?(call: Omit<CommandCall, "prepared">): Promise<unknown>;
  command?(call: CommandCall, tx: Tx): Promise<unknown>;
  query?(method: QueryName, params: unknown): Promise<unknown>;
  /** A stream command: no receipt, dropped silently when its target is gone (protocol.md §4.1). */
  stream?(method: StreamName, params: unknown): void | Promise<void>;
  /** The snapshot of a topic this feature owns; core reads the watermark first. */
  topic?(ref: TopicRef): Promise<FeatureTopicRead>;
  /** Called once, after recovery and before the dispatch gate opens. */
  attach?(host: FeatureHost): Promise<void>;
  /** Engine stop: end the feature's processes and watchers. Nothing may be written after it. */
  close?(): Promise<void>;
  /**
   * Live work this feature owns that keeps the engine from idling (§10.1: Run sessions, open
   * terminals, running checks, I-S5). Read from memory, so it's cheap to poll.
   */
  activeWork?(): number;
}

/** Usage and spending limits (lifecycle.md §4.4). */
export interface UsagePort extends FeaturePort {
  /**
   * The `reached` budget that holds a new paid turn (Q1b, Q7), or null. Read inside a thread step,
   * so it answers from memory.
   */
  reachedBudgetId?(turn: { billing: Billing; threadId: ThreadId }): string | null;
  /** A usage record committed for this thread's turn. */
  usageRecorded?(e: { threadId: ThreadId; turnId: TurnId }): void;
}

/** What the engine adds to a provider session: only what the provider can't load itself (D1). */
export interface SessionContext {
  instructions: string[];
  skillRoots: string[];
  /** Changes whenever the context does; a live session with another digest is reopened. */
  digest: string;
}

export interface RelayPort extends FeaturePort {
  sessionContext?(req: {
    provider: ProviderId;
    cwd: string;
    isolated: boolean;
    projectId: ProjectId;
    projectPath: string;
  }): Promise<SessionContext>;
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

export interface ChecksPort extends FeaturePort, TurnEndHooks {
  /**
   * L5/K8: a turn wants the checkout this check run holds. Cancel it (`superseded`, killing its
   * tree) and release the lease; the turn waits for that release. Called again while it waits.
   */
  supersede?(e: { checkRunId: CheckRunId; threadId: ThreadId }): void;
}

/** Managed sub-agents (subagents.md); another item implements it. */
export interface DelegationPort extends FeaturePort {
  /** A child thread's turn ended (§2.1 step 4). */
  childTurnEnded?(e: TurnEndedEvent): void;
  /** A user Stop on a running turn: stop its descendants (C8, I-C2). */
  cascadeStop?(e: { threadId: ThreadId; turnId: TurnId }): void;
  /** A `childLaunch` request was claimed and answered by the engine (R3 + R6). */
  launchAnswered?(e: { requestId: RequestId; answer: RequestAnswer }): void;
}

export interface FeaturePorts {
  checks: ChecksPort;
  receipts: FeaturePort & TurnEndHooks;
  runSessions: FeaturePort;
  terminal: FeaturePort;
  voice: FeaturePort;
  usage: UsagePort;
  handoff: FeaturePort;
  relay: RelayPort;
  /** Project instructions, per-project agent config and presets (M3.17, M3.18). */
  agentConfig: FeaturePort;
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
}
