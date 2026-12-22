// Tasks and criteria (protocol.md §5.4).
import { z } from "zod";
import {
  CheckId,
  CheckRunId,
  ChildTaskId,
  CriterionId,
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
  /** The original first message. */
  request: z.object({ itemId: ItemId, text: z.string() }),
  /** Set when this task is a managed child. */
  parentChildTaskId: ChildTaskId.optional(),
  /** [M5] Set when it was sent from a plan: the item it does. */
  planItem: TaskPlanItem.optional(),
  createdAt: Iso,
});
export type Task = z.infer<typeof Task>;

/** [M4] */
export const CriterionKind = z.enum(["statement", "command", "manual"]);
export type CriterionKind = z.infer<typeof CriterionKind>;

export const Criterion = z.object({
  id: CriterionId,
  rev: Rev,
  taskId: TaskId,
  kind: CriterionKind,
  text: z.string(),
  version: z.int().positive(),
  checkId: CheckId.optional(),
  sourceItemId: ItemId.optional(),
  removed: z.boolean(),
});
export type Criterion = z.infer<typeof Criterion>;

export const CriterionEvidence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("checkRun"), checkRunId: CheckRunId }),
  z.object({ kind: z.literal("signOff"), by: z.string(), note: z.string().optional() }),
  z.object({ kind: z.literal("override"), by: z.string(), reason: z.string() }),
  z.object({ kind: z.literal("agentReport"), itemId: ItemId }),
  z.object({ kind: z.literal("none") }),
]);

/** [M4] */
export const CriterionEvaluation = z.object({
  id: z.string(),
  criterionId: CriterionId,
  criterionVersion: z.int().positive(),
  threadId: ThreadId,
  tree: GitOid,
  status: z.enum(["unverified", "passed", "failed", "signedOff", "overridden", "claimed"]),
  evidence: CriterionEvidence,
  freshness: Freshness,
  at: Iso,
});
export type CriterionEvaluation = z.infer<typeof CriterionEvaluation>;
