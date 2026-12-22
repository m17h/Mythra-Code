// Second opinions (protocol.md §5.4b, lifecycle.md §9.6, PLAN.md M4.7): an agent of another provider
// reads one attempt's changes and says what it would fix. Only the user starts one, it can only read,
// and it's never started again by itself.
import { z } from "zod";
import { ReceiptId, ReviewRunId, TaskId, ThreadId } from "../ids.ts";
import { Billing, Count, GitOid, Iso, ProviderId } from "../primitives.ts";
import { AccountId } from "./accounts.ts";
import { UsageAmount } from "./usage.ts";

export const ReviewRunStatus = z.enum(["running", "done", "failed", "cancelled"]);
export type ReviewRunStatus = z.infer<typeof ReviewRunStatus>;

/** One review. What it found are `Finding`s with its id as their `reviewRunId`. */
export const ReviewRun = z.object({
  id: ReviewRunId,
  taskId: TaskId,
  attemptThreadId: ThreadId,
  /** The Receipt whose changes it read, and the files that Receipt describes. */
  receiptId: ReceiptId,
  tree: GitOid,
  provider: ProviderId,
  model: z.string(),
  effort: z.string().nullable(),
  /** The sign-in it runs on (M3.38). Absent: the user's own (`main`). */
  account: AccountId.optional(),
  /** Who pays: what the user was shown before they started it. */
  billing: Billing,
  status: ReviewRunStatus,
  /** `failed`: why, for the user. What the reviewer had written by then is kept all the same. */
  error: z.string().optional(),
  /** What the reviewer says about the changes as a whole. */
  summary: z.string().optional(),
  /**
   * What couldn't be read of its answer as findings, word for word: all of it, or the entries that made
   * no sense. Show it with the review: nothing the reviewer wrote is dropped.
   */
  rawText: z.string().optional(),
  /** How many things it asked to do and was refused: it may only read. */
  refused: Count,
  /** Once it ended, when the provider reported it. */
  usage: UsageAmount.optional(),
  startedAt: Iso,
  endedAt: Iso.optional(),
});
export type ReviewRun = z.infer<typeof ReviewRun>;
