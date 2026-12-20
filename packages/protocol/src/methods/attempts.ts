// Commands: attempts, handoff, land and criteria (protocol.md §4.3).
import { z } from "zod";
import { BindingInput, CriterionKind, LandMode, ReviewRef } from "../entities/index.ts";
import {
  CheckId,
  CriterionId,
  ItemId,
  QueueEntryId,
  ReceiptId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Empty, GitOid } from "../primitives.ts";
import { command, req } from "./define.ts";

export const attemptCommands = {
  "attempt.markReviewed": command(
    "host",
    req("thread"),
    z.object({ threadId: ThreadId, receiptId: ReceiptId }),
    Empty,
  ),
  /** Commits the receipt's tree, not the live worktree. */
  "attempt.keep": command(
    "host",
    req("thread"),
    z.object({
      threadId: ThreadId,
      receiptId: ReceiptId,
      message: z.string().min(1),
      /** [M4] */
      acceptStale: z.boolean().optional(),
    }),
    z.object({ commit: GitOid, branch: z.string() }),
  ),
  "attempt.discard": command("host", req("thread"), z.object({ threadId: ThreadId }), Empty),
  "attempt.requestChanges": command(
    "send",
    req("thread"),
    z.object({ threadId: ThreadId, text: z.string(), refs: z.array(ReviewRef) }),
    z.union([z.object({ turnId: TurnId }), z.object({ queueEntryId: QueueEntryId })]),
    "M4",
  ),
  /** Target is the source thread's task. */
  "attempt.tryAnother": command(
    "send",
    req("task"),
    z.object({ sourceThreadId: ThreadId, binding: BindingInput }),
    z.object({ threadId: ThreadId, turnId: TurnId }),
    "M4",
  ),
  /**
   * Continues the source as a new attempt (`A2`) whose first message is `briefing`, verbatim.
   * STALE_SOURCE when the source ran, queued or changed its tree since `previewId`; THREAD_BUSY
   * while it runs. `turnId` is null when a reached spending limit holds the first message.
   */
  "handoff.start": command(
    "send",
    req("thread"),
    z.object({
      sourceThreadId: ThreadId,
      previewId: z.string().min(1),
      /** `HandoffPreview.sourceTree`; null for a source without a Git checkout. */
      sourceTree: GitOid.nullable(),
      /** The edited text. */
      briefing: z
        .string()
        .min(1)
        .max(256 * 1024),
      target: BindingInput,
      checkout: z.enum(["same", "newWorktree"]),
    }),
    z.object({ threadId: ThreadId, turnId: TurnId.nullable() }),
  ),
  "land.start": command(
    "host",
    req("thread"),
    z.object({
      threadId: ThreadId,
      mode: LandMode,
      target: z.string().min(1),
      previewId: z.string().min(1),
    }),
    z.object({ landId: z.string() }),
    "M4",
  ),

  "criteria.pin": command(
    "send",
    req("task"),
    z.object({
      taskId: TaskId,
      kind: CriterionKind,
      text: z.string().min(1),
      sourceItemId: ItemId.optional(),
      checkId: CheckId.optional(),
    }),
    z.object({ criterionId: CriterionId }),
    "M4",
  ),
  "criteria.edit": command(
    "send",
    req("criterion"),
    z.object({
      criterionId: CriterionId,
      text: z.string().min(1),
      checkId: CheckId.nullable().optional(),
    }),
    z.object({ version: z.int().positive() }),
    "M4",
  ),
  "criteria.remove": command(
    "send",
    req("criterion"),
    z.object({ criterionId: CriterionId }),
    Empty,
    "M4",
  ),
  "criteria.signOff": command(
    "host",
    req("criterion"),
    z.object({
      criterionId: CriterionId,
      threadId: ThreadId,
      tree: GitOid,
      note: z.string().optional(),
    }),
    z.object({ evaluationId: z.string() }),
    "M4",
  ),
  "criteria.override": command(
    "host",
    req("criterion"),
    z.object({
      criterionId: CriterionId,
      threadId: ThreadId,
      tree: GitOid,
      reason: z.string().min(1),
    }),
    z.object({ evaluationId: z.string() }),
    "M4",
  ),
  "criteria.revoke": command(
    "host",
    req("criterion"),
    z.object({ evaluationId: z.string().min(1) }),
    Empty,
    "M4",
  ),
} as const;
