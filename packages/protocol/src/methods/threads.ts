// Commands: threads, tasks, drafts, blobs, turns, queue, requests, children and follow-ups
// (protocol.md §4.3, §5.7, §5.7a).
import { z } from "zod";
import {
  ATTACHMENT_LIMITS,
  BindingInput,
  FeedbackPassages,
  RequestAnswer,
  TurnInput,
  VISUAL_CHECK,
  VisualCheckFacts,
} from "../entities/index.ts";
import {
  CheckoutId,
  ChildTaskId,
  FollowUpId,
  ItemId,
  ProjectId,
  QueueEntryId,
  RequestId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { BlobRef, Count, Empty } from "../primitives.ts";
import { base64Max, command, none, opt, req } from "./define.ts";

const TurnOrQueued = z.union([
  z.object({ turnId: TurnId }),
  z.object({ queueEntryId: QueueEntryId }),
]);

export const ThreadCheckoutChoice = z.discriminatedUnion("kind", [
  /**
   * `baseRef`: a local branch, which then starts from the newest commit it has here or on its remote
   * and is where the work lands (`Task.baseBranch`), or a commit. Default: the current branch.
   */
  z.object({ kind: z.literal("newWorktree"), baseRef: z.string().optional() }),
  z.object({ kind: z.literal("projectFolder") }),
  z.object({ kind: z.literal("existing"), checkoutId: CheckoutId }),
]);

export const threadCommands = {
  "thread.create": command(
    "send",
    none,
    z.object({
      projectId: ProjectId,
      binding: BindingInput,
      checkout: ThreadCheckoutChoice,
      title: z.string().optional(),
      message: TurnInput.optional(),
    }),
    z.object({ taskId: TaskId, threadId: ThreadId, turnId: TurnId.nullable() }),
  ),
  /**
   * A chat: a thread with no project of the user's. It works in a new private folder the engine
   * owns, so worktrees, Run, checks, Receipts and Land don't apply. `projectId` is the engine's
   * chats project (`Project.builtin`), made the first time.
   */
  "chat.create": command(
    "send",
    none,
    z.object({
      binding: BindingInput,
      title: z.string().optional(),
      message: TurnInput.optional(),
    }),
    z.object({
      projectId: ProjectId,
      taskId: TaskId,
      threadId: ThreadId,
      turnId: TurnId.nullable(),
    }),
  ),
  /** `binding` applies to the next send; queued entries keep theirs. */
  "thread.update": command(
    "send",
    opt("thread"),
    z.object({
      threadId: ThreadId,
      title: z.string().optional(),
      binding: BindingInput.partial().optional(),
    }),
    Empty,
  ),
  /** INVALID_STATE while descendants are active, unless `stopChildren`. */
  "thread.archive": command(
    "send",
    req("thread"),
    z.object({ threadId: ThreadId, archived: z.boolean(), stopChildren: z.boolean().optional() }),
    Empty,
  ),
  /**
   * The thread is open in front of the user, or they said they've seen it: its `finished` Desk entry
   * goes, and what needs the user there is `seen`. Doing it again changes nothing.
   */
  "thread.seen": command("send", none, z.object({ threadId: ThreadId }), Empty),
  "thread.releaseHold": command("send", req("thread"), z.object({ threadId: ThreadId }), Empty),
  "task.update": command(
    "send",
    opt("task"),
    z.object({ taskId: TaskId, title: z.string().optional() }),
    Empty,
  ),
  "task.archive": command(
    "send",
    req("task"),
    z.object({ taskId: TaskId, archived: z.boolean() }),
    Empty,
  ),
  /** Last writer wins. */
  "draft.set": command(
    "send",
    none,
    z.object({
      threadId: ThreadId,
      text: z.string(),
      attachments: z.array(BlobRef),
      feedback: FeedbackPassages.optional(),
    }),
    z.object({ draftRev: Count }),
  ),
  /**
   * An image to attach (PNG, JPEG, GIF or WebP, checked by its bytes; never SVG), stored once by
   * its sha256, so a retried upload returns the same blob. The result's `mime` is what the bytes
   * are, whatever `mime` said. Unreferenced uploads are collected after an hour.
   */
  "blob.put": command(
    "send",
    none,
    z.object({
      name: z.string().min(1),
      mime: z.string().min(1),
      dataBase64: base64Max(ATTACHMENT_LIMITS.imageBytes),
    }),
    z.object({ blob: BlobRef }),
  ),
  /**
   * The answer to a `visual.check`: the picture and how the page came out, or why there is none. The
   * first answer counts; a late one is dropped. The picture goes to the agent and is stored nowhere.
   */
  "visual.checked": command(
    "send",
    none,
    z.object({
      checkId: z.string().min(1),
      outcome: z.union([
        z.object({ pngBase64: base64Max(VISUAL_CHECK.pngBytes), facts: VisualCheckFacts }),
        z.object({ failed: z.string().max(VISUAL_CHECK.messageChars) }),
      ]),
    }),
    Empty,
  ),

  /** Idle → turn; busy or held → queue entry. */
  "turn.send": command(
    "send",
    opt("thread"),
    z.object({ threadId: ThreadId, input: TurnInput, binding: BindingInput.partial().optional() }),
    TurnOrQueued,
  ),
  "turn.steer": command(
    "send",
    none,
    z.object({ threadId: ThreadId, turnId: TurnId, input: TurnInput }),
    Empty,
  ),
  /** `turnId` default: the active turn. `latched` = the turn was still starting. */
  "turn.stop": command(
    "stop",
    none,
    z.object({ threadId: ThreadId, turnId: TurnId.optional() }),
    z.object({ latched: z.boolean() }),
  ),
  /**
   * Undo this turn (decisions/0010): the files this thread's turns changed from that turn on go
   * back to how they were when it started; files changed only outside those turns stay. Changes
   * files only, never HEAD, the branch or Git's index. STALE_SOURCE when the thread ran or the
   * files changed since `previewId`; THREAD_BUSY while a turn, checks or a Run session runs there.
   */
  "turn.undo": command(
    "host",
    req("thread"),
    z.object({ threadId: ThreadId, turnId: TurnId, previewId: z.string().min(1) }),
    z.object({ itemId: ItemId, files: Count }),
  ),
  /** Puts back what an undo changed (`itemId`: its notice) while those files are as it left them. */
  "turn.redo": command(
    "host",
    req("thread"),
    z.object({ threadId: ThreadId, itemId: ItemId }),
    z.object({ itemId: ItemId, files: Count }),
  ),
  /** Only for status `unresolved`. */
  "turn.resolve": command(
    "send",
    req("thread"),
    z.object({ turnId: TurnId, decision: z.enum(["retry", "markDelivered", "discard"]) }),
    z.object({ newTurnId: TurnId.optional() }),
  ),
  "queue.edit": command(
    "send",
    req("queueEntry"),
    z.object({ queueEntryId: QueueEntryId, input: TurnInput }),
    Empty,
  ),
  "queue.move": command(
    "send",
    req("queueEntry"),
    z.object({ queueEntryId: QueueEntryId, toIndex: Count }),
    Empty,
  ),
  "queue.remove": command(
    "send",
    req("queueEntry"),
    z.object({ queueEntryId: QueueEntryId }),
    Empty,
  ),
  /**
   * "Send now": claims a pending entry once and steers it into the running turn, or starts a turn
   * with it when nothing runs. A steer the provider refuses leaves the entry pending; one it never
   * confirms holds it (`deliveryUnknown`). `held`: revalidation held it instead (Q5, Q7).
   */
  "queue.steer": command(
    "send",
    req("queueEntry"),
    z.object({ queueEntryId: QueueEntryId }),
    z.object({ via: z.enum(["steer", "turn", "held"]), turnId: TurnId.optional() }),
  ),
  "queue.release": command(
    "send",
    req("queueEntry"),
    z.object({ queueEntryId: QueueEntryId, rebind: z.literal(true) }),
    Empty,
  ),
  "limits.allowOnce": command(
    "host",
    req("queueEntry"),
    z.object({ queueEntryId: QueueEntryId }),
    Empty,
  ),

  "request.answer": command(
    "answer",
    req("request"),
    z.object({ requestId: RequestId, answer: RequestAnswer }),
    z.object({ state: z.literal("claimed") }),
  ),

  /** Cancels the subtree (subagents.md §5.3). */
  "child.cancel": command("stop", opt("childTask"), z.object({ childTaskId: ChildTaskId }), Empty),
  "child.deliverHeld": command(
    "send",
    req("thread"),
    z.object({ parentThreadId: ThreadId }),
    z.object({ turnId: TurnId.optional() }),
  ),
  "child.dismissHeld": command(
    "send",
    req("thread"),
    z.object({ parentThreadId: ThreadId }),
    Empty,
  ),
  "child.approveAllFromRun": command(
    "answer",
    none,
    z.object({ parentTurnId: TurnId }),
    z.object({ approved: Count }),
  ),

  /** Cancels a waiting follow-up, or one that fired but whose wake hasn't gone out (followups.md §4). */
  "followUp.cancel": command("stop", opt("followUp"), z.object({ followUpId: FollowUpId }), Empty),
} as const;
