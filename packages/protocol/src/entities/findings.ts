// Findings (protocol.md §5.4a): notes pinned to lines of one attempt's diff. The user writes them on
// a Receipt (M4.5) and a second opinion writes them too (M4.7), in the same shape. Request changes
// sends the open ones back to the attempt's agent.
import { z } from "zod";
import { FindingId, ItemId, ReceiptId, ReviewRunId, TaskId, ThreadId } from "../ids.ts";
import { Count, Iso } from "../primitives.ts";
import { ReviewRef } from "./receipts.ts";
import { UsageAmount } from "./usage.ts";

/** `new`: lines of the attempt's files. `old`: lines it removed, numbered as the base has them. */
export const DiffSide = z.enum(["new", "old"]);
export type DiffSide = z.infer<typeof DiffSide>;

/** Worst first. It says how much a finding matters; none of them blocks Keep or Land. */
export const FindingSeverity = z.enum(["blocker", "shouldFix", "note"]);
export type FindingSeverity = z.infer<typeof FindingSeverity>;

export const FindingSource = z.enum(["user", "review"]);
export type FindingSource = z.infer<typeof FindingSource>;

/** The longest text a finding can have. */
export const FINDING_BODY_MAX = 4000;

export const Finding = z.object({
  id: FindingId,
  taskId: TaskId,
  /** The attempt whose diff it's about. */
  attemptThreadId: ThreadId,
  /**
   * Where its lines are now: the engine follows them as the attempt goes on. A second opinion can also
   * say something that's on no line of the diff: then `path` is empty, both lines are 0, and `body`
   * says what it's about.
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

  // The engine's own, on top of what a reviewer writes.
  /**
   * The Receipt whose diff `path` and the lines are in. Right after a run it's the one before the
   * attempt's newest, until the engine has followed the lines there: pin it to no other diff.
   */
  receiptId: ReceiptId.optional(),
  /**
   * Its lines are gone from that diff: changed beyond recognition, deleted, or, for `old`, put back.
   * `path` and the lines then say where they last were. It stays open until the user resolves it.
   */
  outdated: z.boolean().optional(),
  /** What its lines say, or said before they were gone; the first of them when there are many. */
  quote: z.string().optional(),
});
export type Finding = z.infer<typeof Finding>;

/**
 * What Request changes would send right now (M4.5). The user sees `text`, may edit it, and
 * `attempt.requestChanges` sends exactly what they confirmed.
 */
export const RequestChangesPreview = z.object({
  threadId: ThreadId,
  /** Empty when no finding is open and no criterion fails: there's nothing to ask for yet. */
  text: z.string(),
  /** What the text was written from, in its order. */
  refs: z.array(ReviewRef),
  /** How many of the refs are findings, and how many are failing done criteria. */
  findings: Count,
  criteria: Count,
});
export type RequestChangesPreview = z.infer<typeof RequestChangesPreview>;

/** What a message told an attempt after its first one. */
export const LaterInstruction = z.object({
  /** The message in the attempt's thread, which has all of it. */
  itemId: ItemId,
  at: Iso,
  /** Its first 1,000 characters; empty when it was only images. */
  text: z.string(),
  truncated: z.boolean(),
});
export type LaterInstruction = z.infer<typeof LaterInstruction>;

/** What one attempt took so far (M4.5), to hold attempts side by side. */
export const AttemptTotals = z.object({
  threadId: ThreadId,
  /** Its own runs that ended, and how long they took together. */
  runs: Count,
  durationMs: Count,
  /** All it used, its sub-agents' included, second opinions on it not; null: nothing reported. */
  usage: UsageAmount.nullable(),
  /**
   * What it was told after its first message, oldest first: follow-ups, messages sent into a run and
   * requested changes. Attempts at a task start from the same request, so this is what one had to go
   * by and another didn't. Only what reached the agent counts. Absent from an older engine.
   */
  instructions: z.array(LaterInstruction).optional(),
});
export type AttemptTotals = z.infer<typeof AttemptTotals>;
