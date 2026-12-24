// Threads, turns and queue entries (protocol.md §5.5, lifecycle.md §2–§4).
import { z } from "zod";
import {
  CheckoutId,
  ChildTaskId,
  ItemId,
  ProjectId,
  QueueEntryId,
  ReceiptId,
  SnapshotId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import {
  AccessLevel,
  Billing,
  BlobRef,
  Count,
  GitOid,
  Iso,
  ProviderId,
  Rev,
  Sha256Hex,
} from "../primitives.ts";
import { AccountCarry, AccountId } from "./accounts.ts";
import { LandRecord } from "./land.ts";
import { UsageAmount } from "./usage.ts";

export const BindingInput = z.object({
  provider: ProviderId,
  model: z.string().min(1),
  effort: z.string().nullable().optional(),
  /** Provider-native permission mode id. */
  permissionMode: z.string().min(1),
  /**
   * Which of the provider's sign-ins runs it (M3.38). Absent: the provider's default account for a
   * new thread; a thread re-captured later names its own, so it never moves by itself.
   */
  account: AccountId.optional(),
});
export type BindingInput = z.infer<typeof BindingInput>;

/** `Required<BindingInput>` plus what the engine resolves at capture time. */
export const Binding = BindingInput.required().extend({
  accessLevel: AccessLevel,
  authFingerprint: z.string(),
  billing: Billing,
  checkoutId: CheckoutId.nullable(),
  checkoutIdentity: z.string().nullable(),
  isolated: z.boolean(),
  /** The sign-in it runs on (M3.38). Absent: the user's own (`main`). */
  account: AccountId.optional(),
});
export type Binding = z.infer<typeof Binding>;

export const BINDING_KEYS = [
  "provider",
  "model",
  "effort",
  "permissionMode",
  "accessLevel",
  "authFingerprint",
  "billing",
  "checkoutId",
  "checkoutIdentity",
  "isolated",
  "account",
] as const satisfies readonly (keyof Binding)[];

export const ThreadActivity = z.enum([
  "idle",
  "queued",
  "starting",
  "running",
  "stopping",
  "waitingOnYou",
  "held",
  "unresolved",
  "checking",
  "waitingChildren",
]);
export type ThreadActivity = z.infer<typeof ThreadActivity>;

export const DispatchHold = z.object({
  reason: z.enum([
    "deliveryUnknown",
    "engineRestart",
    "checkoutQuarantined",
    "providerUnavailable",
  ]),
  since: Iso,
  turnId: TurnId.optional(),
});
export type DispatchHold = z.infer<typeof DispatchHold>;

export const ThreadLineage = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("root") }),
  z.object({ kind: z.literal("sibling"), of: ThreadId }),
  z.object({
    kind: z.literal("handoff"),
    from: ThreadId,
    /** The source's checkout as `handoff.start` pinned it; null without a Git commit to pin. */
    snapshotId: SnapshotId.nullable(),
    /** sha256 of the briefing the new thread started from (as sent, edits included). */
    briefingDigest: Sha256Hex,
  }),
  z.object({ kind: z.literal("child"), parentThreadId: ThreadId, childTaskId: ChildTaskId }),
]);
export type ThreadLineage = z.infer<typeof ThreadLineage>;

/**
 * Where a thread's title came from (decisions/0007). `placeholder`: no message yet ("New task");
 * `firstMessage`: the first message's first line, which a generated title may replace;
 * `generated`: written by the title model; `user`: set by the user, never overwritten. Absent on
 * threads made before M3.22 and on threads an agent or the engine named (never regenerated).
 */
export const ThreadTitleSource = z.enum(["placeholder", "firstMessage", "generated", "user"]);
export type ThreadTitleSource = z.infer<typeof ThreadTitleSource>;

export const Thread = z.object({
  id: ThreadId,
  rev: Rev,
  projectId: ProjectId,
  taskId: TaskId,
  /** "A", "B", "A2". */
  label: z.string(),
  title: z.string(),
  titleSource: ThreadTitleSource.optional(),
  /** Applies to the next send. */
  binding: Binding,
  checkoutId: CheckoutId.nullable(),
  lineage: ThreadLineage,
  state: z.enum(["open", "handedOff", "archived"]),
  /**
   * Set when bulk cleanup took it out of Mythra (§5.3b); `state` is then `archived`. A removed
   * thread is never listed, unarchived or sent to again.
   */
  removedAt: Iso.optional(),
  review: z.enum(["unreviewed", "reviewed", "kept", "discarded"]),
  keptCommit: GitOid.optional(),
  keptStale: z.boolean().optional(),
  /** The latest Land of this attempt (protocol.md §6 "Land"). */
  land: LandRecord.optional(),
  /** Derived by the engine (lifecycle.md §11); clients never compute it. */
  activity: ThreadActivity,
  hold: DispatchHold.nullable(),
  activeTurnId: TurnId.nullable(),
  latestReceiptId: ReceiptId.nullable(),
  /**
   * Never shown as identity. `provider`: whose session it is, and where alone it resumes (absent
   * before that was recorded: see `conversationProvider`). `account`: the sign-in it ran on (absent:
   * the user's own); it resumes only there (M3.38). `briefing`: what it started from after a move
   * without its transcript; its instructions hold it, so a resume needs it again. `idleClosedAt`:
   * the engine ended its idle process then; the next message resumes it (lifecycle.md §2.3).
   * `allowed`: what the user allowed "for this session" in that permission mode, in the adapter's
   * own terms; every resume in the same mode gets it.
   */
  providerSession: z
    .object({
      sessionId: z.string(),
      runtimeGeneration: Count,
      provider: ProviderId.optional(),
      account: AccountId.optional(),
      briefing: z.string().optional(),
      idleClosedAt: Iso.optional(),
      allowed: z.object({ permissionMode: z.string(), grants: z.array(z.string()) }).optional(),
    })
    .optional(),
  /**
   * Set when the user moved the thread to another account (`thread.continueOnAccount`) and no turn
   * has started there yet: how its next session gets the conversation.
   */
  carry: AccountCarry.optional(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Thread = z.infer<typeof Thread>;

/**
 * The provider whose agent has this thread's conversation, or null while no message has reached
 * one. No provider can resume another's session, so a thread bound to a different one goes on
 * without the conversation (product.md §2.12).
 */
export function conversationProvider<P extends string>(thread: {
  binding: { provider: P };
  providerSession?: { provider?: P | undefined } | undefined;
}): P | null {
  const session = thread.providerSession;
  return session ? (session.provider ?? thread.binding.provider) : null;
}

/**
 * Attempts at one task share its title, so a list tells each one after the first by its letter:
 * `B`, or `B2` once it was handed off. Undefined for `A` and what continues it.
 */
export function attemptLetter(thread: { label: string }): string | undefined {
  return /^A\d*$/.test(thread.label) ? undefined : thread.label;
}

/** A thread's title where a letter can't stand beside it: "Fix the upload test · B". */
export function attemptTitle(thread: { label: string; title: string }): string {
  const letter = attemptLetter(thread);
  return letter ? `${thread.title} · ${letter}` : thread.title;
}

export const FEEDBACK_LIMITS = { passages: 20, passageChars: 8_000 } as const;

/** A passage of an agent's reply the user gives feedback on: what it says, and the reply's item. */
export const FeedbackPassage = z.object({
  itemId: ItemId,
  text: z.string().min(1).max(FEEDBACK_LIMITS.passageChars),
});
export type FeedbackPassage = z.infer<typeof FeedbackPassage>;

export const FeedbackPassages = z.array(FeedbackPassage).max(FEEDBACK_LIMITS.passages);

export const TurnInput = z.object({
  text: z.string(),
  attachments: z.array(BlobRef).optional(),
  /** What `text` is about. The provider gets it as quoted context ahead of the text (§5.5c). */
  feedback: FeedbackPassages.optional(),
  /** Explicit skill references. */
  skills: z.array(z.string()).optional(),
});
export type TurnInput = z.infer<typeof TurnInput>;

export const TurnStatus = z.enum([
  "queued",
  "starting",
  "running",
  "stopping",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "unresolved",
  "abandoned",
]);
export type TurnStatus = z.infer<typeof TurnStatus>;

/** `inFlight` is internal and shown as "sending" (lifecycle.md §3). */
export const Delivery = z.enum(["notSent", "inFlight", "accepted", "unknown"]);
export type Delivery = z.infer<typeof Delivery>;

export const TurnOrigin = z.enum([
  "user",
  "queue",
  "handoff",
  "requestChanges",
  "delegated",
  "childWake",
  "retry",
  "runFind",
]);
export type TurnOrigin = z.infer<typeof TurnOrigin>;

export const TurnEndReason = z.enum([
  "completed",
  "userStop",
  "parentStop",
  "forcedStop",
  "providerError",
  "processExited",
  "engineLost",
  "startTimeout",
  "resolvedByUser",
  "reconciled",
]);

export const TurnError = z.object({
  kind: z.enum([
    "usageLimit",
    "auth",
    "billingRefused",
    "crash",
    "protocol",
    "startTimeout",
    "unknown",
  ]),
  message: z.string(),
  retryAt: Iso.optional(),
});

export const Turn = z.object({
  id: TurnId,
  rev: Rev,
  threadId: ThreadId,
  seq: Count,
  input: TurnInput,
  binding: Binding,
  origin: TurnOrigin,
  retryOf: TurnId.optional(),
  queueEntryId: QueueEntryId.optional(),
  status: TurnStatus,
  delivery: Delivery,
  stopRequested: z.boolean(),
  /** Only while queued. */
  waitingFor: z.enum(["lease", "provider", "dispatchGate", "agentSlot"]).optional(),
  endReason: TurnEndReason.optional(),
  error: TurnError.optional(),
  runtime: z.object({
    generation: Count,
    sessionId: z.string().optional(),
    providerTurnId: z.string().optional(),
  }),
  startSnapshotId: SnapshotId.optional(),
  endSnapshotId: SnapshotId.optional(),
  receiptId: ReceiptId.optional(),
  usage: UsageAmount.optional(),
  createdAt: Iso,
  startedAt: Iso.optional(),
  endedAt: Iso.optional(),
});
export type Turn = z.infer<typeof Turn>;

export const QueueHoldReason = z.enum([
  "contextChanged",
  "priorTurnNotCompleted",
  "spendingLimit",
  "engineRestart",
  /** `queue.steer` wrote it to the running turn and the provider never confirmed or refused it. */
  "deliveryUnknown",
]);

export const QueueEntry = z.object({
  id: QueueEntryId,
  rev: Rev,
  threadId: ThreadId,
  position: Count,
  input: TurnInput,
  /** Captured at enqueue. */
  binding: Binding,
  requires: z.object({ afterTurnId: TurnId.nullable(), status: z.literal("completed") }),
  state: z.enum(["pending", "held", "dispatching", "dispatched", "removed"]),
  hold: z
    .object({
      reason: QueueHoldReason,
      diff: z
        .partialRecord(
          z.enum(BINDING_KEYS),
          z.object({ queued: z.unknown(), current: z.unknown() }),
        )
        .optional(),
      budgetId: z.string().optional(),
    })
    .optional(),
  allowOnce: z.boolean().optional(),
  dispatchedTurnId: TurnId.optional(),
  /**
   * Set while `queue.steer` delivers the entry into this running turn (state `dispatching`). It
   * then becomes `dispatched` (taken), `pending` again (refused) or `held` (`deliveryUnknown`).
   */
  steer: z.object({ turnId: TurnId }).optional(),
  createdAt: Iso,
});
export type QueueEntry = z.infer<typeof QueueEntry>;
