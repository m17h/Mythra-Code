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
  /**
   * Git only: HEAD has a commit. While it's false a worktree has nothing to start from, so new threads
   * work in the project folder. The engine keeps it current; absent when the repository can't be read.
   */
  hasCommit: z.boolean().optional(),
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

/** The most left-out files a result names; it also says how many there were. */
export const MAX_LEFT_OUT = 50;

/** A file Mythra kept out of a commit it made (H3), and why. It stays in the folder as it is. */
export const LeftOutFile = z.object({
  /** Relative to the project, with `/`. */
  path: z.string(),
  /** `large`: over 50 MB. `repository`: a folder that's a Git repository of its own. */
  reason: z.enum(["secret", "large", "repository"]),
});
export type LeftOutFile = z.infer<typeof LeftOutFile>;

/** What Mythra did to make a folder a Git repository with a first commit (H3). */
export const ProjectGitSetup = z.object({
  /** It made the repository. False: there was one, without a commit; or see `problem`. */
  initialized: z.boolean(),
  committed: z.boolean(),
  /** How many files the first commit has. */
  files: Count,
  /** There was no `.gitignore`, so it wrote one. */
  wroteIgnore: z.boolean(),
  leftOut: z.array(LeftOutFile).max(MAX_LEFT_OUT),
  leftOutCount: Count,
  /** Why there's no repository or no commit, as sentences to show. */
  problem: z.string().nullable(),
});
export type ProjectGitSetup = z.infer<typeof ProjectGitSetup>;

/** What the new-thread screen shows about a project's repository (`project.gitState`). */
export const ProjectGitState = z.object({
  /** The branch checked out in the project folder; null when it's on none, or not a repository. */
  current: z.string().nullable(),
  /** The repository's default branch, when it's here. */
  fallback: z.string().nullable(),
  /** Local branches a thread can start from, the latest commit first. Mythra's own aren't listed. */
  branches: z.array(z.string()),
  /** Changes in the folder that aren't committed; the first 20 by name. Null when they can't be read. */
  uncommitted: z.object({ count: Count, files: z.array(z.string()) }).nullable(),
});
export type ProjectGitState = z.infer<typeof ProjectGitState>;

export const LeaseWriter = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("turnGroup"), threadId: ThreadId }),
  z.object({ kind: z.literal("checkRun"), checkRunId: CheckRunId }),
  z.object({
    kind: z.literal("gitOp"),
    op: z.enum(["keep", "handoff", "remove", "land", "undo", "tick", "commit"]),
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
  /**
   * `candidate`: in the attempt's own checkout, after the agent stops. `reproduction` (M4.4): shows a
   * problem, so it runs on the task's base too, each in a throwaway copy with the approved scripts.
   */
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
  /**
   * Reproduction checks (M4.4): the scripts the command runs, as they were approved. Every run gets
   * these, whatever its tree holds. For a `package.json`, the scripts the command reaches.
   */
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

/** One way an attempt changed what judges it (M4.4), with the files. */
export const ReviewReason = z.object({
  kind: z.enum([
    /** A script the attempt wrote for the check, which nobody approved. */
    "reproScriptUnapproved",
    "testsDeleted",
    "testsSkipped",
    "testsModified",
    /** The test runner's own configuration. */
    "configChanged",
    /** An approved script, on runs from before `replacedScripts`. */
    "reproScriptEdited",
  ]),
  paths: z.array(z.string()),
});
export type ReviewReason = z.infer<typeof ReviewReason>;

export const CheckRun = z.object({
  id: CheckRunId,
  checkId: CheckId,
  checkVersion: z.int().positive(),
  /** Absent: `candidate`. A `reproduction` runs on a throwaway copy, never in the checkout (M4.4). */
  kind: z.enum(["candidate", "reproduction"]).optional(),
  threadId: ThreadId,
  /** The turn whose end started it. Absent: started by hand, or by Land. */
  turnId: TurnId.optional(),
  /** `base`: a reproduction check on the files the task started from (M4.4); never a verdict. */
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
  /** A reproduction's is relative to its copy, which is gone. */
  cwd: z.string(),
  toolchain: z.record(z.string(), z.string()),
  outputId: OutputId,
  outputTruncated: z.boolean(),
  /**
   * An attempt's reproduction check (M4.4): the attempt changed its tests, so a pass proves nothing
   * until the user has looked. Absent when there's nothing to look at.
   */
  needsReview: z.array(ReviewReason).min(1).optional(),
  /**
   * An attempt's reproduction check: the approved scripts the attempt edited or deleted. The approved
   * versions ran in their place, so this alone takes nothing from a pass (decisions/0016).
   */
  replacedScripts: z.array(z.string()).min(1).optional(),
  /** On `passed` and `failed` runs (M4.2). */
  freshness: Freshness.optional(),
  startedAt: Iso.optional(),
  endedAt: Iso.optional(),
});
export type CheckRun = z.infer<typeof CheckRun>;
