// Findings (protocol.md §5.4a): notes on one attempt's diff, pinned to its lines. The user writes them
// on a Receipt (M4.5) and a second opinion writes them too (M4.7), in the same shape.
import { z } from "zod";
import { FindingId, ReceiptId, ReviewRunId, TaskId, ThreadId } from "../ids.ts";
import { Count, Iso } from "../primitives.ts";

/** `new`: lines of the attempt's files. `old`: lines it removed, numbered as the base has them. */
export const DiffSide = z.enum(["new", "old"]);
export type DiffSide = z.infer<typeof DiffSide>;

/** Worst first. It says how much a finding matters; none of them blocks Keep or Land. */
export const FindingSeverity = z.enum(["blocker", "shouldFix", "note"]);
export type FindingSeverity = z.infer<typeof FindingSeverity>;

export const FindingSource = z.enum(["user", "review"]);
export type FindingSource = z.infer<typeof FindingSource>;

export const Finding = z.object({
  id: FindingId,
  taskId: TaskId,
  /** The attempt whose diff it's about. */
  attemptThreadId: ThreadId,
  /**
   * Where it points, as that diff numbers its lines. A reviewer's finding may name less: lines 0 to 0
   * are about the whole file, and an empty `path` too is about none (`isPinned`). That's also how a
   * reply that couldn't be read as findings is kept: one note, with the reply as its body.
   */
  path: z.string(),
  startLine: Count,
  /** The last line, itself included. */
  endLine: Count,
  side: DiffSide,
  severity: FindingSeverity,
  body: z.string(),
  source: FindingSource,
  /** `review`: the second opinion it came from. */
  reviewRunId: ReviewRunId.optional(),
  createdAt: Iso,
  resolvedAt: Iso.optional(),
  /** The Receipt whose diff `path` and the lines are in. */
  receiptId: ReceiptId.optional(),
});
export type Finding = z.infer<typeof Finding>;

/** Whether a finding names lines. One that doesn't is shown beside the diff, never on a line of it. */
export function isPinned(f: Pick<Finding, "path" | "startLine">): boolean {
  return f.path !== "" && f.startLine > 0;
}
