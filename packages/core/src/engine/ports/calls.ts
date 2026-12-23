// What a feature port is handed: commands, topic reads, lease requests and turn events.
import type {
  Checkout,
  CheckoutLease,
  CheckRun,
  CheckRunId,
  CommandName,
  Delivery,
  Principal,
  Receipt,
  SnapshotId,
  Thread,
  ThreadId,
  TurnId,
  TurnOrigin,
  TurnStatus,
} from "@mythra/protocol";
import type { Tx } from "../tx.ts";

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

/** What a feature sees of a thread's step: its transaction and time, and what it reports. */
export interface FeatureStep {
  readonly tx: Tx;
  readonly at: string;
  /** The thread as this step sees it. */
  readonly thread: Thread;
  /** Replaces the thread's title with a generated one (M3.22); the caller checks it may. */
  setGeneratedTitle(title: string): void;
  /** A Receipt (and the check runs it queued) was written in this step. */
  receiptAdded(r: Receipt, runs: readonly CheckRun[]): void;
  /** One of the thread's check runs was written in this step. */
  checkRunChanged(run: CheckRun): void;
}

export interface FeatureLeaseRequest {
  threadId: ThreadId;
  op: FeatureLeaseOp;
  /**
   * Rows to commit in the same transaction as the lease change, only when it succeeds. It may run
   * again on a lost revision race, so it must only build `tx`. `step` is the thread's step, for
   * telling it about a check run that changed (the Desk and the thread's activity follow).
   */
  write?(tx: Tx, at: string, checkout: Checkout, step: FeatureStep): void;
}

export type FeatureLeaseReply =
  | { ok: true; checkout: Checkout; lease: CheckoutLease }
  /**
   * Never waits. `noCheckout`: no resolved checkout to lease. `turnActive`: the thread has a
   * non-terminal turn (I-K3). `busy`: another writer or a quarantine holds it (`lease` says who).
   */
  | { ok: false; reason: "noCheckout" | "turnActive" | "busy"; lease: CheckoutLease | null };

export interface TurnEndedEvent {
  threadId: ThreadId;
  turnId: TurnId;
  status: TurnStatus;
  accepted: boolean;
  gitCheckout: boolean;
  startSnapshotId?: SnapshotId;
  endSnapshotId?: SnapshotId;
  /** Repositories inside the checkout that the turn changed, which no snapshot holds. */
  nestedRepos?: string[];
}

/**
 * Receipts and post-run checks (§2.1 steps 6–7) hook in here. The promise settles once they're
 * written (the checks needn't have run): only then can the run's end be announced.
 */
export interface TurnEndHooks {
  turnEnded?(e: TurnEndedEvent): void | Promise<void>;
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

/** How a new worktree's setup command ended (product.md §2.1 "Before each worktree"). */
export interface WorktreeSetupResult {
  status: "ok" | "failed" | "timedOut" | "errored";
  exitCode?: number;
  durationMs: number;
  /** Why it couldn't start, for `errored`. */
  message?: string;
}
