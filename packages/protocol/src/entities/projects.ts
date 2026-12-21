// Projects, checkouts, snapshots, checks (protocol.md §5.3).
import { z } from "zod";
import {
  CheckId,
  CheckoutId,
  CheckRunId,
  HostId,
  OutputId,
  ProjectId,
  SnapshotId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Count, GitOid, Iso, ProviderId, Rev, Sha256Hex } from "../primitives.ts";

export const Project = z.object({
  id: ProjectId,
  rev: Rev,
  name: z.string(),
  path: z.string(),
  hostId: HostId,
  kind: z.enum(["git", "folder"]),
  state: z.enum(["ready", "missing", "removed"]),
  trusted: z.boolean(),
  worktreeSetupCommand: z.string().nullable(),
  defaultProvider: ProviderId.optional(),
  defaultModel: z.string().optional(),
  createdAt: Iso,
  /**
   * Set on the one project the engine owns for chats (`chat.create`): it holds every chat, each in
   * its own private folder, and is never trusted, edited or removed. Lists of the user's projects
   * leave it out and show its threads as Chats.
   */
  builtin: z.enum(["chats"]).optional(),
});
export type Project = z.infer<typeof Project>;

export const LeaseWriter = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("turnGroup"), threadId: ThreadId }),
  z.object({ kind: z.literal("checkRun"), checkRunId: CheckRunId }),
  z.object({
    kind: z.literal("gitOp"),
    op: z.enum(["keep", "handoff", "remove", "land", "undo"]),
  }),
]);
export type LeaseWriter = z.infer<typeof LeaseWriter>;

export const CheckoutLease = z.object({
  state: z.enum(["free", "held", "quarantined"]),
  writer: LeaseWriter.optional(),
  shared: z.object({ runSessions: Count, terminals: Count }),
  quarantine: z.object({ pid: z.int().positive(), exePath: z.string(), since: Iso }).optional(),
});
export type CheckoutLease = z.infer<typeof CheckoutLease>;

export const Checkout = z.object({
  id: CheckoutId,
  rev: Rev,
  projectId: ProjectId,
  kind: z.enum(["worktree", "projectFolder", "conversationOnly"]),
  path: z.string(),
  /** Resolved real path + volume/file id; junction-safe. */
  identity: z.string(),
  branch: z.string().optional(),
  baseCommit: GitOid.optional(),
  lease: CheckoutLease,
  setup: z.enum(["none", "pending", "running", "done", "failed"]),
  diskBytes: Count.optional(),
  createdAt: Iso,
  /** The worktree was removed (`checkout.remove`); the row stays for history and nothing runs in it. */
  removedAt: Iso.optional(),
});
export type Checkout = z.infer<typeof Checkout>;

export const Snapshot = z.object({
  id: SnapshotId,
  checkoutId: CheckoutId,
  head: GitOid,
  tree: GitOid,
  capturedAt: Iso,
  /** `undo`: what the checkout held just before an undo, which Redo puts back. */
  kind: z.enum(["base", "turnStart", "turnEnd", "checkBefore", "checkAfter", "handoff", "undo"]),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const CheckDraft = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  /** Relative to the checkout. */
  cwd: z.string().optional(),
  /** `reproduction` is [M4]. */
  kind: z.enum(["candidate", "reproduction"]),
  /** Default 600. */
  timeoutSec: z.int().positive().optional(),
  /** Files whose hash pins the definition, e.g. package.json. */
  inputs: z.array(z.string()).optional(),
});
export type CheckDraft = z.infer<typeof CheckDraft>;

export const CheckDefinition = CheckDraft.extend({
  id: CheckId,
  rev: Rev,
  projectId: ProjectId,
  version: z.int().positive(),
  state: z.enum(["approved", "needsReapproval", "disabled"]),
  inputHashes: z.record(z.string(), z.string()),
  approvedAt: Iso,
  approvedBy: z.string(),
  /** Made for one task's done criterion (M4.1): it runs only for that task's attempts. */
  taskId: TaskId.optional(),
  /** [M4] reproduction scripts. */
  pinnedFiles: z.array(z.object({ path: z.string(), digest: Sha256Hex })).optional(),
});
export type CheckDefinition = z.infer<typeof CheckDefinition>;

export const StaleReason = z.enum([
  "treeChanged",
  "definitionChanged",
  "criterionChanged",
  "baseChanged",
]);
export type StaleReason = z.infer<typeof StaleReason>;

/**
 * Whether a result still describes the files as they are (M4.2). Computed when served, never
 * stored. `unknown`: the files are being read, or can't be.
 */
export const Freshness = z.discriminatedUnion("state", [
  z.object({ state: z.literal("current") }),
  z.object({ state: z.literal("stale"), reasons: z.array(StaleReason).min(1) }),
  z.object({ state: z.literal("unknown") }),
]);
export type Freshness = z.infer<typeof Freshness>;

export const CheckRunStatus = z.enum([
  "queued",
  "preparing",
  "running",
  "verifying",
  "passed",
  "failed",
  "errored",
  "timedOut",
  "cancelled",
]);
export type CheckRunStatus = z.infer<typeof CheckRunStatus>;

export const CheckRun = z.object({
  id: CheckRunId,
  checkId: CheckId,
  checkVersion: z.int().positive(),
  threadId: ThreadId,
  turnId: TurnId.optional(),
  /** `base` = reproduction baseline [M4]. */
  target: z.enum(["attempt", "base"]),
  tree: GitOid,
  treeAfter: GitOid.optional(),
  status: CheckRunStatus,
  cancelReason: z.enum(["user", "superseded", "engineStopped"]).optional(),
  exitCode: z.int().optional(),
  durationMs: Count.optional(),
  mutated: z.boolean().optional(),
  mutatedFiles: z.array(z.string()).optional(),
  command: z.string(),
  cwd: z.string(),
  toolchain: z.record(z.string(), z.string()),
  outputId: OutputId,
  outputTruncated: z.boolean(),
  /** On `passed` and `failed` runs (M4.2). */
  freshness: Freshness.optional(),
  startedAt: Iso.optional(),
  endedAt: Iso.optional(),
});
export type CheckRun = z.infer<typeof CheckRun>;
