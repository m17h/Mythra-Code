// Tasks and criteria (protocol.md §5.4).
import { z } from "zod";
import {
  CheckId,
  CheckRunId,
  ChildTaskId,
  CriterionId,
  EvaluationId,
  ItemId,
  ProjectId,
  SnapshotId,
  TaskId,
  ThreadId,
} from "../ids.ts";
import { GitOid, Iso, Rev } from "../primitives.ts";
import { TaskPlanItem } from "./plans.ts";
import { Freshness } from "./projects.ts";

export const Task = z.object({
  id: TaskId,
  rev: Rev,
  projectId: ProjectId,
  title: z.string(),
  state: z.enum(["open", "kept", "abandoned", "archived"]),
  /** Null for non-Git projects. */
  baseSnapshotId: SnapshotId.nullable(),
  /**
   * The user's branch the task started from, fixed when it started: its work lands there, whatever is
   * checked out by then. Absent for a task without a branch, or from before this
   * was recorded: then it's the one checked out in the project folder.
   */
  baseBranch: z.string().optional(),
  /** The original first message. */
  request: z.object({ itemId: ItemId, text: z.string() }),
  /** Set when this task is a managed child. */
  parentChildTaskId: ChildTaskId.optional(),
  /** [M5] Set when it was sent from a plan: the item it does. */
  planItem: TaskPlanItem.optional(),
  createdAt: Iso,
});
export type Task = z.infer<typeof Task>;

/** A `command` is proven by a check; the other two only by the user's own sign-off. */
export const CriterionKind = z.enum(["statement", "command", "manual"]);
export type CriterionKind = z.infer<typeof CriterionKind>;

/** The longest text a criterion can have. */
export const CRITERION_TEXT_MAX = 4000;

/** One "Done when" of a task (M4.1). Every attempt of the task shares it. */
export const Criterion = z.object({
  id: CriterionId,
  rev: Rev,
  taskId: TaskId,
  kind: CriterionKind,
  text: z.string(),
  /** 1, then one more for each edit that changes it. */
  version: z.int().positive(),
  /** `command`: the check that proves it. */
  checkId: CheckId.optional(),
  /** The message, or the command in the Work log, it was pinned from. */
  sourceItemId: ItemId.optional(),
  removed: z.boolean(),
});
export type Criterion = z.infer<typeof Criterion>;

/** What a criterion said at one version (`criteria.history`). */
export const CriterionVersion = z.object({
  version: z.int().positive(),
  text: z.string(),
  checkId: CheckId.optional(),
  at: Iso,
});
export type CriterionVersion = z.infer<typeof CriterionVersion>;

export const CriterionEvidence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("checkRun"), checkRunId: CheckRunId }),
  z.object({ kind: z.literal("signOff"), by: z.string(), note: z.string().optional() }),
  z.object({ kind: z.literal("override"), by: z.string(), reason: z.string() }),
  z.object({ kind: z.literal("agentReport"), itemId: ItemId }),
  z.object({ kind: z.literal("none") }),
]);
export type CriterionEvidence = z.infer<typeof CriterionEvidence>;

/**
 * One verdict (M4.1): a criterion's version, on one attempt, for one tree. Don't read `status` for
 * a pass: `verdictOf` says which verdict counts, and `isMet` whether the criterion is done.
 */
export const CriterionEvaluation = z.object({
  id: EvaluationId,
  criterionId: CriterionId,
  criterionVersion: z.int().positive(),
  threadId: ThreadId,
  tree: GitOid,
  status: z.enum(["unverified", "passed", "failed", "signedOff", "overridden", "claimed"]),
  evidence: CriterionEvidence,
  /** Computed when served, never stored. */
  freshness: Freshness,
  /** When the evidence was made: a check run's end, or the sign-off. */
  at: Iso,
  /** The user took this sign-off or override back; it's only history from then on. */
  revokedAt: Iso.optional(),
});
export type CriterionEvaluation = z.infer<typeof CriterionEvaluation>;
