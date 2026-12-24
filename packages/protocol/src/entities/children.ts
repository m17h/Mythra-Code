// Child tasks: the wire mirror of one `delegated_tasks` row (protocol.md §5.7, subagents.md §3).
import { z } from "zod";
import { ChildTaskId, ReceiptId, RequestId, ThreadId, TurnId } from "../ids.ts";
import { AccessLevel, Billing, Iso, ProviderId, Rev } from "../primitives.ts";
import { AgentReport } from "./receipts.ts";
import { UsageAmount } from "./usage.ts";

export const ChildRole = z.enum(["implementation", "research", "review", "test", "general"]);
export type ChildRole = z.infer<typeof ChildRole>;

export const ChildIsolation = z.enum(["shared", "worktree"]);

export const ChildTaskStatus = z.enum([
  "awaitingLaunchApproval",
  "queued",
  "starting",
  "running",
  "waitingChildren",
  "blocked",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "launchDenied",
]);
export type ChildTaskStatus = z.infer<typeof ChildTaskStatus>;

/** The most sub-agents at work at once: for one thread, or on the whole computer. */
export const SlotLimit = z.enum(["thread", "machine"]);
export type SlotLimit = z.infer<typeof SlotLimit>;

export const ChildStopCause = z.enum([
  "toolCancel",
  "userStop",
  "cascade",
  "parentGone",
  "engineRestart",
  "launchFailed",
]);

export const ChildLaunchApproval = z.enum(["notRequired", "pending", "approved", "denied"]);

export const ChildDelivery = z.enum([
  "none",
  "pending",
  "claimed",
  "delivered",
  "acknowledged",
  "disposed",
]);

export const ChildResultSource = z.enum(["report", "lastMessage", "failure"]);

export const ChildTask = z.object({
  id: ChildTaskId,
  rev: Rev,
  parentThreadId: ThreadId,
  parentTurnId: TurnId,
  rootThreadId: ThreadId,
  depth: z.int().positive(),
  /** A follow-up reuses the same child thread. */
  childThreadId: ThreadId,
  /** Set by mythra_thread_send to a finished child. */
  followUpOf: ChildTaskId.optional(),
  title: z.string(),
  role: ChildRole,
  provider: ProviderId,
  model: z.string(),
  effort: z.string().optional(),
  executedModel: z.string().optional(),
  isolation: ChildIsolation,
  base: z.object({ kind: z.enum(["snapshot", "head"]), ref: z.string() }).optional(),
  checkoutPath: z.string(),
  access: AccessLevel,
  ceilingAtLaunch: AccessLevel,
  billing: z.object({ source: Billing, label: z.string() }),
  launchApproval: ChildLaunchApproval,
  launchRequestId: RequestId.optional(),
  status: ChildTaskStatus,
  /** Only while queued: the limit on sub-agents at work that holds it back (subagents.md §6). */
  waitsForSlot: SlotLimit.optional(),
  stopCause: ChildStopCause.optional(),
  result: z
    .object({
      summary: z.string(),
      source: ChildResultSource,
      report: AgentReport.optional(),
      receiptId: ReceiptId.optional(),
      truncated: z.boolean(),
    })
    .optional(),
  delivery: ChildDelivery,
  usage: UsageAmount.optional(),
  createdAt: Iso,
  startedAt: Iso.optional(),
  endedAt: Iso.optional(),
});
export type ChildTask = z.infer<typeof ChildTask>;
