// The feature ports and the engine's port bundle. They refer to each other (a feature is handed
// the engine's ports), so they share one file.

import type { GitHubAccess, GitHubRepo, PullRequests } from "@mythra/git";
import type {
  Billing,
  CheckId,
  CheckoutId,
  CheckRun,
  CheckRunId,
  HostId,
  ItemId,
  OutputId,
  OverBudget,
  Principal,
  ProjectGitHub,
  ProjectId,
  ProviderId,
  QueryName,
  Receipt,
  RequestAnswer,
  RequestId,
  StreamName,
  TaskId,
  ThreadId,
  TopicRef,
  TurnId,
} from "@mythra/protocol";
import type { BlobStore } from "../../store/blobs.ts";
import type { Store } from "../../store/store.ts";
import type { Tx } from "../tx.ts";
import type { ClockPort, ExecPort, IdPort, NotifyPort } from "./basics.ts";
import type {
  CommandCall,
  FeatureLeaseReply,
  FeatureLeaseRequest,
  FeatureStep,
  FeatureTopicRead,
  TurnChangedEvent,
  TurnEndedEvent,
  TurnEndHooks,
  WorktreeSetupResult,
} from "./calls.ts";
import type { GitIdentity, GitPort, LandTools } from "./git.ts";
import type { AgentConfigPort, AgentToolsPort, ProviderPort, SessionContext } from "./provider.ts";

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
  /**
   * Runs `fn` as one step of the thread's actor, so rows a feature writes about a thread (its
   * Receipt, its check runs) commit with the thread's derived activity and Desk entries. `fn` may
   * run again on a lost revision race, so it must only build the step.
   */
  thread<T>(threadId: ThreadId, fn: (s: FeatureStep) => T | Promise<T>): Promise<T>;
  /**
   * These results of one thread with their freshness (lifecycle.md §9.3), from one read of its
   * files now. Every Receipt and check run a feature answers with goes through here.
   */
  withFreshness(
    threadId: ThreadId,
    r: { receipts?: readonly Receipt[]; checkRuns?: readonly CheckRun[] },
  ): Promise<{ receipts: Receipt[]; checkRuns: CheckRun[] }>;
  /**
   * The provider's program changed: idle sessions on it close, and every other thread's next turn
   * opens a new one, so it runs the program as it is then. Running turns go on. With `account`, its
   * sign-in changed: the same for that account's sessions alone.
   */
  renewSessions(providers: readonly ProviderId[], account?: string): Promise<void>;
  /** The thread's checks settled (followups.md §4.3); call after the results committed. */
  checksSettled(threadId: ThreadId, passed: boolean): void;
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
  /**
   * A turn on this provider ended (once, after commit), whatever its status: the credits left on
   * the provider's key may have changed (M3.34).
   */
  providerTurnEnded?(e: { provider: ProviderId; account?: string }): void;
  /**
   * Provider detection was published (start-up, a refresh, a billing or key change), after commit:
   * a provider back on its sign-in shows its plan limits again and reads them (M3.37).
   */
  providersChanged?(): void;
  /**
   * Whether one of a provider's sign-ins is at its plan limit now, by what it last reported (M3.38):
   * an account at its limit is never offered to continue a thread on, and the move is refused.
   */
  accountAtLimit?(provider: ProviderId, account: string): boolean;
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

export interface ChecksPort extends FeaturePort, TurnEndHooks {
  /**
   * L5/K8: a turn wants the checkout this check run holds. Cancel it (`superseded`, killing its
   * tree) and release the lease; the turn waits for that release. Called again while it waits.
   */
  supersede?(e: { checkRunId: CheckRunId; threadId: ThreadId }): void;
  /**
   * Land (M4.8): every approved check, now, in the thread's checkout, whose Git-op lease Land
   * holds (so the runs take no lease of their own). Resolves with each run's name and status once
   * all have ended; an engine stop cancels them.
   */
  landChecks?(e: { threadId: ThreadId; tree: string }): Promise<{ name: string; status: string }[]>;
  /**
   * The check that proves a done criterion's command (M4.1): the project's with that command, else
   * the task's own, made (or turned on again) in `tx`. Making one approves the command to run here,
   * so it needs `mayRun` (FORBIDDEN) and a trusted project (PROJECT_UNTRUSTED). `from`: the checkout
   * whose files pin the new check's inputs; null for the project folder.
   */
  checkFor?(
    e: {
      projectId: ProjectId;
      taskId: TaskId;
      command: string;
      from: string | null;
      by: { id: string; mayRun: boolean };
      at: string;
    },
    tx: Tx,
  ): Promise<CheckId>;
  /** No criterion uses this check any more: one that was made for a task is turned off. */
  releaseCheck?(checkId: CheckId, tx: Tx): Promise<void>;
  /**
   * Where the throwaway copies are that reproduction checks (M4.4) and second opinions (M4.7) work
   * in, for the disk budget (M4.6).
   */
  copiesDirs?: readonly string[];
}

/** What Mythra's folders take, and safe cleanup (M4.6); core's `disk/` implements it. */
export interface DiskPort extends FeaturePort {
  /**
   * Why more worktrees in a project don't fit the user's disk budget, from the sizes last measured
   * (it measures nothing), or null when they fit or there's no budget.
   */
  overBudget?(more: { projectId: ProjectId; count: number }): Promise<OverBudget | null>;
}

/** Pull requests with Mythra's own sign-in, or why not. */
export type GitHubPulls =
  | { state: "ready"; pulls: PullRequests }
  /** `canSignIn`: false in a build without Mythra's OAuth App. */
  | { state: "signedOut"; canSignIn: boolean }
  /** Signed in, but not to this repository, or GitHub couldn't be asked. */
  | { state: "refused"; reason: string };

/**
 * Mythra's own sign-in to GitHub (decisions/0017, 7). Its token leaves the feature only through `access`,
 * for the environment of one Git command at a time.
 */
export interface GitHubPort extends FeaturePort {
  /** Signs the engine's Git commands in (`withGitHub`). */
  access?: GitHubAccess;
  /** Null when the repository isn't where Mythra signs in (a company's own GitHub). */
  pullRequests?(repo: GitHubRepo): Promise<GitHubPulls | null>;
  /** Who commits in a new project when the user has no Git identity; null when not signed in. */
  identity?(): Promise<GitIdentity | null>;
  /**
   * Makes the repository `name`, adds it to `folder` as `remote`, pushes the folder's branch when it's
   * `committed`, and says what became of each. Asks GitHub once; never throws for what GitHub answers.
   */
  makeRepository?(e: {
    folder: string;
    name: string;
    private: boolean;
    remote: string;
    committed: boolean;
  }): Promise<ProjectGitHub>;
  /**
   * Clones `source` into the empty folder `target`, telling the `github` topic how far it is. Gives
   * what's missing in it, in words, or null. Throws a GitError when it failed or was stopped; what's in
   * `target` then is the caller's to remove.
   */
  clone?(e: { source: string; target: string }): Promise<string | null>;
}

/** A sub-agent's run that wants to start (delegation/slots.ts). */
export interface SlotAsk {
  turnId: TurnId;
  threadId: ThreadId;
  parentThreadId: ThreadId;
  projectId: string;
  /** The user sent this message themselves. */
  byUser: boolean;
}

/** Managed sub-agents (subagents.md); core's `delegation/` implements it. */
export interface DelegationPort extends FeaturePort {
  /** Any turn's status or delivery changed: child task status, and wake acceptance. */
  turnChanged?(e: TurnChangedEvent): void;
  /** Whether a sub-agent's run may start now (I6). If not, its thread is kicked once it may. */
  agentSlot?(a: SlotAsk): boolean;
  /** That run can't start yet for another reason: its slot goes to the next. */
  agentSlotFree?(turnId: TurnId): void;
  /** The user removed the last message queued in an idle thread: a wake may have waited behind it. */
  queueCleared?(threadId: ThreadId): void;
  /** A child thread's turn ended (§2.1 step 4). */
  childTurnEnded?(e: TurnEndedEvent): void;
  /** A user Stop on a running turn: stop its descendants (C8, I-C2). */
  cascadeStop?(e: { threadId: ThreadId; turnId: TurnId }): void;
  /** A `childLaunch` request was claimed and answered by the engine (R3 + R6). */
  launchAnswered?(e: { requestId: RequestId; answer: RequestAnswer }): void;
  /** A child's approval or question opened; it goes to the parent agent (decisions/0006). */
  childRequestOpened?(e: { requestId: RequestId; childThreadId: ThreadId }): void;
  /** A thread's checks settled: `checksPassed` follow-ups on it may fire. */
  checksSettled?(e: { threadId: ThreadId; passed: boolean }): void;
}

/** Generated thread titles (M3.22): follows each thread's first turn after commit. */
export interface TitlesPort extends FeaturePort {
  turnChanged?(e: TurnChangedEvent): void;
}

/** Host actions, and the processes the engine starts for a checkout outside any turn. */
export interface HostPort extends FeaturePort {
  /**
   * Starts a project's setup command in a new worktree, through mythra-spawn. Its output is a
   * `tool` output of the timeline item `itemId` (core adds the item next), readable as `outputId`
   * once this resolves. `done` settles when the command has ended; it never rejects.
   */
  startWorktreeSetup?(req: {
    threadId: ThreadId;
    checkoutId: CheckoutId;
    itemId: ItemId;
    cwd: string;
    command: string;
  }): Promise<{ outputId: OutputId; done: Promise<WorktreeSetupResult> }>;
  /**
   * A provider tool's streamed output (an agent's command): a `tool` output of the timeline item
   * `itemId`, kept like Run output (a bounded tail in memory, every byte in a spill file).
   * `append` and `end` are fire-and-forget; nothing is appended after `end`.
   */
  startToolOutput?(req: { itemId: ItemId }): Promise<OutputId>;
  appendToolOutput?(outputId: OutputId, data: string): void;
  endToolOutput?(outputId: OutputId): void;
}

export interface FeaturePorts {
  checks: ChecksPort;
  receipts: FeaturePort & TurnEndHooks;
  /** Second opinions (`review.*`, M4.7). */
  reviews: FeaturePort;
  runSessions: FeaturePort;
  terminal: FeaturePort;
  /** Signing in to a provider (`accounts.signIn`, U2). */
  accounts: FeaturePort;
  voice: FeaturePort;
  usage: UsagePort;
  /** `usage.history` (decisions/0012); absent unless the engine reads the provider logs. */
  usageHistory: FeaturePort;
  handoff: FeaturePort;
  relay: RelayPort;
  /** Project instructions, per-project agent config and presets (M3.17, M3.18). */
  /** `agents`: the limits it resolves, which delegation and follow-ups apply. */
  agentConfig: FeaturePort & { readonly agents?: AgentConfigPort };
  host: HostPort;
  engineControl: FeaturePort;
  delegation: DelegationPort;
  titles: TitlesPort;
  disk: DiskPort;
  github: GitHubPort;
  /** Updating the programs providers run on (`updates.*`, Settings › Updates). */
  programUpdates: FeaturePort;
}

/**
 * Where a plan item's done criteria go (M5.2). Plans only say what they are; keeping them, and what
 * proves them, belongs to the done criteria (M4.1).
 */
export interface CriteriaSeeder {
  /**
   * Gives a task just made from a plan item its first criteria, in order. Runs after the task
   * committed, never throws, and does nothing in an engine without done criteria.
   */
  seed(e: { principal: Principal; taskId: TaskId; statements: readonly string[] }): Promise<void>;
}

export interface EnginePorts {
  providers: ProviderPort;
  git: GitPort;
  land: LandTools;
  exec: ExecPort;
  clock: ClockPort;
  ids: IdPort;
  notify: NotifyPort;
  features: FeaturePorts;
  /** Digest-addressed files under `<dataDir>/blobs` (images, large visuals). */
  blobs: BlobStore;
  /** Mythra's `/mcp` tools for each provider session; absent in tests that don't need them. */
  agentTools?: AgentToolsPort;
  agentConfig?: AgentConfigPort;
  /** Default: `criteria.pin`, one command per statement (plans/criteria.ts). */
  criteria?: CriteriaSeeder;
}
