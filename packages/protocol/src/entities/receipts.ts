// Receipts, diffs, handoff and the Land preview (protocol.md §5.6).
import { z } from "zod";
import {
  CheckRunId,
  CriterionId,
  FindingId,
  ReceiptId,
  SnapshotId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Billing, Count, GitOid, Iso, ProviderId, Sha256Hex } from "../primitives.ts";
import { ContextPreview } from "./desk.ts";
import { LandChoice, LandOwnChanges } from "./land.ts";
import { PlanTickPreview } from "./plans.ts";
import { Freshness } from "./projects.ts";
import { UsageAmount } from "./usage.ts";

export const AgentReport = z.object({
  summary: z.string(),
  verified: z.array(z.string()),
  notVerified: z.array(z.string()),
  risks: z.array(z.string()),
  followUps: z.array(z.string()),
});
export type AgentReport = z.infer<typeof AgentReport>;

export const RiskFlag = z.object({
  kind: z.enum([
    "testsDeleted",
    "testsModified",
    "testsSkipped",
    "dependencyChanged",
    "lockfileChanged",
    "ciChanged",
    "secretFileTouched",
    "checkInputChanged",
    /** Lint, type, test or build configuration, or `.gitignore`/`.gitattributes`. */
    "configChanged",
    /** Non-test files deleted. */
    "filesDeleted",
    /** Added text that looks like a credential (the value is never copied into the flag). */
    "secretAdded",
    "largeDiff",
    "binaryChanged",
    "outsideCheckoutWrite",
    "reproScriptEdited",
  ]),
  paths: z.array(z.string()),
  detail: z.string().optional(),
});
export type RiskFlag = z.infer<typeof RiskFlag>;

export const DiffStats = z.object({
  files: Count,
  insertions: Count,
  deletions: Count,
  binary: Count,
});

export const DiffFileEntry = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  from: z.string().optional(),
  insertions: Count,
  deletions: Count,
  binary: z.boolean(),
});

export const Receipt = z.object({
  id: ReceiptId,
  threadId: ThreadId,
  taskId: TaskId,
  turnId: TurnId,
  outcome: z.enum(["completed", "interrupted", "failed"]),
  snapshotId: SnapshotId,
  tree: GitOid,
  baseSnapshotId: SnapshotId,
  stats: DiffStats,
  files: z.array(DiffFileEntry),
  checkRunIds: z.array(CheckRunId),
  /**
   * Reproduction checks (M4.4): for each, this attempt's run on `tree` and the run on the task's base
   * it's compared with (`CheckRun.target`). The attempts of a task share its base runs, so one may
   * name another thread.
   */
  reproRunIds: z.array(CheckRunId).optional(),
  risks: z.array(RiskFlag),
  /**
   * Folders in the checkout that are Git repositories of their own (submodules included) and that
   * this turn changed. No snapshot holds their files: they aren't in `files`, and undo leaves them.
   */
  nestedRepos: z.array(z.string()).optional(),
  agentReport: AgentReport.nullable(),
  /**
   * The run's last message, when its agent filed no report: then it's the only word there is from the
   * agent. Cut at 16 KiB. Absent when it said nothing, and on Receipts from before this existed.
   */
  lastMessage: z.object({ text: z.string(), truncated: z.boolean() }).optional(),
  usage: UsageAmount.optional(),
  durationMs: Count,
  provider: ProviderId,
  model: z.string(),
  /** Whether the files are still the ones this Receipt describes (M4.2); its tree alone decides. */
  freshness: Freshness.optional(),
  /** A commit message drafted from the task and the agent's report, for Keep to start from. */
  keepMessage: z.string().optional(),
  createdAt: Iso,
});
export type Receipt = z.infer<typeof Receipt>;

export const DiffScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cumulative") }),
  z.object({ kind: z.literal("turn"), turnId: TurnId }),
  z.object({ kind: z.literal("snapshots"), from: SnapshotId, to: SnapshotId }),
  z.object({ kind: z.literal("receipt"), receiptId: ReceiptId }),
]);
export type DiffScope = z.infer<typeof DiffScope>;

export const DiffSummary = z.object({
  from: z.object({ snapshotId: SnapshotId, tree: GitOid }),
  to: z.object({ snapshotId: z.union([SnapshotId, z.literal("live")]), tree: GitOid }),
  files: z.array(DiffFileEntry),
  stats: DiffStats,
});
export type DiffSummary = z.infer<typeof DiffSummary>;

export const FileDiff = z.object({
  path: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
  oldMode: z.string().optional(),
  newMode: z.string().optional(),
  hunks: z.array(
    z.object({
      oldStart: Count,
      oldLines: Count,
      newStart: Count,
      newLines: Count,
      lines: z.array(z.object({ t: z.enum([" ", "+", "-"]), s: z.string() })),
    }),
  ),
});
export type FileDiff = z.infer<typeof FileDiff>;

export const HandoffSectionId = z.enum([
  "request",
  "criteria",
  "progress",
  "changes",
  "checks",
  "report",
  "state",
  "openQuestions",
  "excerpts",
  "snapshot",
]);
export type HandoffSectionId = z.infer<typeof HandoffSectionId>;

export const HandoffPreview = z.object({
  /**
   * The source's revision this briefing was built from (its latest run and queued messages).
   * Opaque; `handoff.start` refuses with STALE_SOURCE when it no longer matches.
   */
  previewId: z.string(),
  sourceThreadId: ThreadId,
  /** The checkout's working tree right now; null when the source has no Git checkout. */
  sourceTree: GitOid.nullable(),
  briefing: z.string(),
  /** Deterministic for the same inputs. */
  briefingDigest: Sha256Hex,
  sections: z.array(
    z.object({
      id: HandoffSectionId,
      title: z.string(),
      included: z.boolean(),
    }),
  ),
  target: z.object({
    provider: ProviderId,
    model: z.string(),
    billing: Billing,
    authLabel: z.string(),
  }),
  /** What the target agent will load; null when Agent Relay's preview isn't available. */
  context: ContextPreview.nullable(),
  /**
   * True while the source has an active turn or sub-agents: `handoff.start` is refused
   * (THREAD_BUSY) until they end.
   */
  sourceBusy: z.boolean(),
  /** False while the source is busy, or another writer holds its checkout. */
  sameCheckoutAllowed: z.boolean(),
  /** A Git checkout with a commit to branch from. */
  newWorktreeAllowed: z.boolean(),
});
export type HandoffPreview = z.infer<typeof HandoffPreview>;

/** What `land.start` would do for a kept attempt right now (protocol.md §6 "Land"). */
export const LandPreview = z.object({
  /** Opaque; `land.start` refuses with STALE_SOURCE once the attempt or the target moved. */
  previewId: z.string(),
  threadId: ThreadId,
  /** The attempt's branch (`mythra/<slug>`). */
  branch: z.string(),
  /** The kept commit Land starts from. */
  source: GitOid,
  /**
   * The user's branch the task started from (`Task.baseBranch`), whatever is checked out now; for a task
   * without one, the branch checked out in the project folder, or null when that's detached.
   */
  target: z.string().nullable(),
  /** Commits on the target the attempt doesn't have, and the attempt's own. */
  behind: Count,
  ahead: Count,
  /** What the attempt changes since it and the target parted. */
  patchStat: DiffStats,
  /** Paths the attempt and the target both change in ways Git can't merge: Land would stop. */
  conflicts: z.array(z.string()),
  /** The approved checks that run first, by name. */
  checks: z.array(z.string()),
  merge: LandChoice,
  pr: LandChoice.extend({
    /** `owner/name` on GitHub, the remote and its base branch, when there is one. */
    repo: z.string().nullable(),
    remote: z.string().nullable(),
    base: z.string().nullable(),
    /** Signing in to GitHub in Mythra is what's missing. */
    signIn: z.boolean().optional(),
    /** Who opens it: Mythra's own sign-in, or the GitHub CLI. */
    via: z.enum(["mythra", "gh"]).optional(),
  }),
  /** Why Land can't start right now (a turn, a sub-agent, uncommitted files), or null. */
  blocked: z.string().nullable(),
  /** Uncommitted paths in the attempt's folder, up to 20. */
  dirty: z.array(z.string()),
  /** [M5] What `land.start` `tickPlan` would do now; absent when the task does no plan item. */
  planTick: PlanTickPreview.optional(),
  /** The user's own uncommitted changes in the project folder, for `merge`; absent when there are none. */
  mine: LandOwnChanges.optional(),
});
export type LandPreview = z.infer<typeof LandPreview>;

/** What a Request changes message is about (M4.5). */
export const ReviewRef = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("finding"), findingId: FindingId }),
  z.object({
    kind: z.literal("diffLine"),
    path: z.string(),
    line: z.int().positive(),
    side: z.enum(["old", "new"]),
    comment: z.string(),
  }),
  z.object({ kind: z.literal("checkRun"), checkRunId: CheckRunId }),
  z.object({ kind: z.literal("criterion"), criterionId: CriterionId }),
]);
export type ReviewRef = z.infer<typeof ReviewRef>;
