// Requests, items and drafts (protocol.md §5.5, lifecycle.md §5).
import { z } from "zod";
import {
  ChildTaskId,
  ItemId,
  OutputId,
  RequestId,
  RunCommandId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import {
  AccessLevel,
  Billing,
  BlobRef,
  Count,
  EntityRef,
  GitOid,
  Iso,
  ProviderId,
  Rev,
} from "../primitives.ts";
import { AgentReport } from "./receipts.ts";
import { RunCommandDraft } from "./run.ts";
import { FeedbackPassages, TurnOrigin } from "./threads.ts";
import { UndoRecord } from "./undo.ts";
import { ImageMime, ImageSource, VISUAL_LIMITS, VisualKind, VisualUpdate } from "./visuals.ts";

export const RequestKind = z.enum(["approval", "question", "childLaunch", "runControl"]);
export type RequestKind = z.infer<typeof RequestKind>;

export const RequestPrompt = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    action: z.enum(["command", "fileChange", "network", "mcpTool", "outsideCheckout", "other"]),
    title: z.string(),
    detail: z.string().optional(),
    command: z.string().optional(),
    cwd: z.string().optional(),
    paths: z.array(z.string()).optional(),
  }),
  z.object({
    kind: z.literal("question"),
    questions: z.array(
      z.object({
        id: z.string(),
        /** A word or two on what it's about ("Database"), when the agent gave one. */
        header: z.string().optional(),
        text: z.string(),
        options: z
          .array(
            z.object({ id: z.string(), label: z.string(), description: z.string().optional() }),
          )
          .optional(),
        multiSelect: z.boolean(),
        allowText: z.boolean(),
      }),
    ),
  }),
  z.object({
    kind: z.literal("childLaunch"),
    childTaskId: ChildTaskId,
    provider: ProviderId,
    model: z.string(),
    effort: z.string().optional(),
    billing: Billing,
    billingLabel: z.string(),
    priceHint: z.string().optional(),
    budgetHeadroom: z
      .array(z.object({ budgetId: z.string(), remainingUsd: z.number() }))
      .optional(),
    isolation: z.enum(["shared", "worktree"]),
    checkoutPath: z.string(),
    access: AccessLevel,
    depth: z.int().positive(),
    /** First 300 characters of the brief. */
    taskPreview: z.string().max(300),
  }),
  z.object({
    kind: z.literal("runControl"),
    /** `save`: change the project's Run commands; it runs none of them. */
    action: z.enum(["start", "stop", "restart", "save"]),
    command: z.string().optional(),
    /** The saved command that `start` starts or `stop` stops. */
    name: z.string().optional(),
    commandId: RunCommandId.optional(),
    save: z.array(RunCommandDraft).optional(),
    /** Names of the commands to remove. */
    remove: z.array(z.string()).optional(),
    /** The name of the command that becomes the default. */
    makeDefault: z.string().optional(),
  }),
]);
export type RequestPrompt = z.infer<typeof RequestPrompt>;

export const RequestAnswer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approval"), optionId: z.string(), feedback: z.string().optional() }),
  /** No answers at all: the user skipped the request. */
  z.object({
    kind: z.literal("question"),
    answers: z.array(
      z.object({
        questionId: z.string(),
        optionIds: z.array(z.string()),
        text: z.string().optional(),
      }),
    ),
  }),
  z.object({ kind: z.literal("childLaunch"), approve: z.boolean() }),
  z.object({
    kind: z.literal("runControl"),
    approve: z.boolean(),
    remember: z.literal("thread").optional(),
  }),
]);
export type RequestAnswer = z.infer<typeof RequestAnswer>;

export const Request = z.object({
  id: RequestId,
  rev: Rev,
  threadId: ThreadId,
  turnId: TurnId,
  runtimeGeneration: Count,
  kind: RequestKind,
  blocking: z.boolean(),
  state: z.enum(["open", "claimed", "answered", "undelivered", "expired"]),
  prompt: RequestPrompt,
  /** Approval only; empty for other kinds. */
  options: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      kind: z.enum(["allow", "allowSession", "deny", "other"]),
    }),
  ),
  /**
   * A sub-agent's approval or question goes to its parent agent, never to the user
   * (decisions/0006): the parent answers it with `mythra_request_answer`, or the engine denies it.
   * It never becomes a Desk entry, a notification or an approval card; the child's transcript
   * still shows it, and `claim.by` says who answered (`agent:<parentThreadId>` or `engine`).
   */
  routedTo: z.object({ kind: z.literal("parentAgent"), parentThreadId: ThreadId }).optional(),
  claim: z.object({ by: z.string(), at: Iso, answer: RequestAnswer }).optional(),
  expiredReason: z
    .enum(["turnEnded", "providerWithdrew", "runtimeChanged", "unsupportedDenied"])
    .optional(),
  createdAt: Iso,
});
export type Request = z.infer<typeof Request>;

export const ToolKind = z.enum([
  "command",
  "edit",
  "read",
  "search",
  "web",
  "mcp",
  "subagent",
  "mythra",
  "other",
]);
export type ToolKind = z.infer<typeof ToolKind>;

/**
 * A Keep that made its commit but couldn't bring the checkout's index up to date (a lock was in the
 * way): committing what `git status` shows staged then would undo the kept work.
 */
export const UnfinishedKeep = z.object({
  commit: GitOid,
  /** The commit it was made on. */
  parent: GitOid,
  /** Sums up what the index had for the commit's files then. */
  staged: z.string(),
});
export type UnfinishedKeep = z.infer<typeof UnfinishedKeep>;

export const NoticeKind = z.enum([
  "handoffIn",
  "handoffOut",
  "childResult",
  "deliveryUnknown",
  "checksDone",
  "queueHeld",
  "limitWarning",
  "engineRestart",
  "info",
  /** Undo this turn (decisions/0010): the item carries `undo`. */
  "undo",
  "redo",
  /** Land (decisions/0010): it stopped, landed, or opened a pull request. */
  "land",
  /** The user moved the thread to another of the provider's sign-ins (M3.38). */
  "accountSwitch",
  /** The agent started without the conversation so far: a new provider, or a session that was lost. */
  "freshStart",
  /** The Git snapshot before or after the turn (`turnId`) failed: once per turn, with what that costs. */
  "snapshotFailed",
  /** An agent changed the project's Run commands. */
  "runCommands",
]);

const itemBase = {
  id: ItemId,
  threadId: ThreadId,
  turnId: TurnId.nullable(),
  seq: Count,
  at: Iso,
};

export const Item = z.discriminatedUnion("type", [
  z.object({
    ...itemBase,
    type: z.literal("user"),
    text: z.string(),
    attachments: z.array(BlobRef),
    feedback: FeedbackPassages.optional(),
    origin: TurnOrigin,
  }),
  z.object({ ...itemBase, type: z.literal("assistant"), text: z.string(), streaming: z.boolean() }),
  z.object({ ...itemBase, type: z.literal("reasoning"), text: z.string(), streaming: z.boolean() }),
  z.object({
    ...itemBase,
    type: z.literal("tool"),
    tool: ToolKind,
    status: z.enum(["running", "done", "failed", "cancelled"]),
    title: z.string(),
    summary: z.string().optional(),
    command: z
      .object({ cmd: z.string(), cwd: z.string().optional(), exitCode: z.int().optional() })
      .optional(),
    outputId: OutputId.optional(),
    paths: z.array(z.string()).optional(),
    childTaskId: ChildTaskId.optional(),
  }),
  z.object({ ...itemBase, type: z.literal("request"), requestId: RequestId }),
  z.object({ ...itemBase, type: z.literal("report"), report: AgentReport }),
  z.object({
    ...itemBase,
    type: z.literal("notice"),
    notice: NoticeKind,
    text: z.string(),
    refs: z.array(EntityRef).optional(),
    /** On an `undo` notice: what Redo needs. */
    undo: UndoRecord.optional(),
    /** A Git lock file that stopped this, while `git.removeLock` may still take it away. */
    lock: z.string().optional(),
    /** On Keep's notice while Git's index still waits for the kept files: `attempt.finishKeep`. */
    unfinishedKeep: UnfinishedKeep.optional(),
  }),
  /**
   * Agent-made HTML, SVG, Mermaid or a chart (`content` is then a ChartSpec as JSON). Exactly one of
   * `content` (up to VISUAL_LIMITS.inlineBytes) or `blob` (`blob.read`) holds it; `size` is its
   * length in bytes either way. Clients render it only in a sandboxed frame (protocol.md §5.5a).
   */
  z
    .object({
      ...itemBase,
      type: z.literal("visual"),
      title: z.string().max(VISUAL_LIMITS.titleChars),
      kind: VisualKind,
      content: z.string().optional(),
      blob: BlobRef.optional(),
      size: Count,
      /** The agent's preferred inline height in CSS pixels; clients may ignore it. */
      height: z.int().min(40).max(4_000).optional(),
      /** Set when it's a newer version of a visual shown before (`mythra_show`'s `replaces`). */
      update: VisualUpdate.optional(),
    })
    .refine((v) => (v.content === undefined) !== (v.blob === undefined), {
      message: "a visual has exactly one of content or blob",
    }),
  /** A raster picture stored as a blob; dimensions when the engine could read them. */
  z.object({
    ...itemBase,
    type: z.literal("image"),
    source: ImageSource,
    mime: ImageMime,
    blob: BlobRef,
    width: z.int().positive().optional(),
    height: z.int().positive().optional(),
    title: z.string().max(VISUAL_LIMITS.titleChars).optional(),
    alt: z.string().max(VISUAL_LIMITS.textChars).optional(),
    caption: z.string().max(VISUAL_LIMITS.textChars).optional(),
  }),
]);
export type Item = z.infer<typeof Item>;

export const Draft = z.object({
  threadId: ThreadId,
  draftRev: Count,
  text: z.string(),
  attachments: z.array(BlobRef),
  feedback: FeedbackPassages.optional(),
  updatedAt: Iso,
  updatedBy: z.string(),
});
export type Draft = z.infer<typeof Draft>;
