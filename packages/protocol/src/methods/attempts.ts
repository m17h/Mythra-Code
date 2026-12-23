// Commands: attempts, handoff, land and criteria (protocol.md §4.3).
import { z } from "zod";
import {
  BindingInput,
  CRITERION_TEXT_MAX,
  CriterionKind,
  LandMine,
  LandMode,
  LandState,
  MergeMethod,
  ReviewRef,
} from "../entities/index.ts";
import {
  CheckId,
  CriterionId,
  EvaluationId,
  ItemId,
  QueueEntryId,
  ReceiptId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Count, Empty, GitOid } from "../primitives.ts";
import { command, none, opt, req } from "./define.ts";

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
  /**
   * Brings Git's index up to date with a kept commit where Keep couldn't (`itemId`: its notice, with
   * `unfinishedKeep`). Refused with nothing changed when the branch no longer has that commit.
   * `left`: how many of its files were staged or committed again since, and stay as they are.
   */
  "attempt.finishKeep": command(
    "host",
    none,
    z.object({ threadId: ThreadId, itemId: ItemId }),
    z.object({ left: Count }),
  ),
  "attempt.discard": command("host", req("thread"), z.object({ threadId: ThreadId }), Empty),
  /**
   * One follow-up to the attempt's agent, exactly as the user confirmed it (M4.5): a run (origin
   * `requestChanges`), or a queue entry while the thread is busy or held, as `turn.send`. `refs`
   * are what it was written from (`attempt.changesPreview`); they must be this attempt's own.
   */
  "attempt.requestChanges": command(
    "send",
    req("thread"),
    z.object({ threadId: ThreadId, text: z.string(), refs: z.array(ReviewRef) }),
    z.union([z.object({ turnId: TurnId }), z.object({ queueEntryId: QueueEntryId })]),
    "M4",
  ),
  /**
   * A sibling attempt (`B`) at the source thread's task, which is the target `expectRev` guards: the
   * same first message, in its own worktree restored to the task's original base. Works while the
   * source runs. `turnId` is null when a reached spending limit holds the message.
   */
  "attempt.tryAnother": command(
    "send",
    req("task"),
    z.object({ sourceThreadId: ThreadId, binding: BindingInput }),
    z.object({ threadId: ThreadId, turnId: TurnId.nullable() }),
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
  /**
   * Land a kept attempt (protocol.md §6 "Land"): checks first, then merge into `target` or push and
   * open a pull request. Answers once Land is claimed; it then runs, and `Thread.land` says how.
   */
  "land.start": command(
    "host",
    req("thread"),
    z.object({
      threadId: ThreadId,
      mode: LandMode,
      /** `LandPreview.target`: the branch the user saw. */
      target: z.string().min(1),
      previewId: z.string().min(1),
      /** [M5] `merge` only: tick the plan item this task does once it's in, unless that needs a look. */
      tickPlan: z.boolean().optional(),
      /** `merge` only, and needed there while `LandPreview.mine.files` has any. */
      mine: LandMine.optional(),
    }),
    z.object({ landId: z.string() }),
  ),
  /**
   * Looks again at a Land's pull request (on return to the thread, or when asked): once merged,
   * the local branch fast-forwards and the attempt's worktree is cleaned up. Never pushes or opens
   * anything.
   */
  "land.refresh": command(
    "host",
    opt("thread"),
    z.object({ threadId: ThreadId }),
    z.object({ state: LandState }),
  ),
  /**
   * Merges the attempt's open pull request on GitHub (`land.pullRequest` says whether it can be), if
   * it's still at `head`; then does what `land.refresh` does for a merged one. GitHub is asked once.
   * INVALID_STATE with GitHub's reason when it refused, and nothing changed. `unknown`: no answer
   * came, and `land.refresh` finds out.
   */
  "land.mergePullRequest": command(
    "host",
    req("thread"),
    z.object({ threadId: ThreadId, method: MergeMethod, head: GitOid }),
    z.object({ state: LandState, unknown: z.boolean() }),
  ),
  /**
   * Puts back changes of the user's a Land set aside and couldn't put back (`LandRecord.setAside`). Files
   * changed on both sides get both versions, marked, and then the stash stays. INVALID_STATE, with
   * nothing written, while one of the files has newer changes.
   */
  "land.putBack": command(
    "host",
    opt("thread"),
    z.object({ threadId: ThreadId, stash: GitOid }),
    z.object({ marked: z.array(z.string()) }),
  ),

  /**
   * Done criteria (M4.1, protocol.md §5.4). They belong to the task, so every attempt shares them.
   * Refused for an agent, whatever its scopes. Pinning a `command` links the check that proves it,
   * or makes one, which approves the command to run here and so needs scope `host`.
   */
  "criteria.pin": command(
    "send",
    req("task"),
    z.object({
      taskId: TaskId,
      kind: CriterionKind,
      text: z.string().min(1).max(CRITERION_TEXT_MAX),
      /** The message, or the command in the Work log, it comes from. */
      sourceItemId: ItemId.optional(),
      /** `command` only: the check that proves it. */
      checkId: CheckId.optional(),
    }),
    z.object({ criterionId: CriterionId }),
    "M4",
  ),
  /** A new version when the text or the check differs; older verdicts then read as stale. */
  "criteria.edit": command(
    "send",
    req("criterion"),
    z.object({
      criterionId: CriterionId,
      text: z.string().min(1).max(CRITERION_TEXT_MAX),
      /** Null: find or make the check for `text`. */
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
  /** The user's own word, for the files in `tree`. STALE_EVIDENCE when they have changed since. */
  "criteria.signOff": command(
    "host",
    req("criterion"),
    z.object({
      criterionId: CriterionId,
      threadId: ThreadId,
      tree: GitOid,
      note: z.string().max(CRITERION_TEXT_MAX).optional(),
    }),
    z.object({ evaluationId: EvaluationId }),
    "M4",
  ),
  /** Accepts a failing check, with a reason. It's recorded as an override and never as a pass. */
  "criteria.override": command(
    "host",
    req("criterion"),
    z.object({
      criterionId: CriterionId,
      threadId: ThreadId,
      tree: GitOid,
      reason: z.string().min(1).max(CRITERION_TEXT_MAX),
    }),
    z.object({ evaluationId: EvaluationId }),
    "M4",
  ),
  /** Takes back a sign-off or an override. `expectRev` is the criterion's revision. */
  "criteria.revoke": command(
    "host",
    req("criterion"),
    z.object({ evaluationId: EvaluationId }),
    Empty,
    "M4",
  ),
} as const;
