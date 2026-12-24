// Desk, relay and context preview (protocol.md §5.10).
import { z } from "zod";
import {
  CheckoutId,
  FollowUpId,
  HostId,
  ProjectId,
  QueueEntryId,
  ReceiptId,
  RequestId,
  TaskId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Count, Iso, ProviderId, Sha256Hex } from "../primitives.ts";

/** How work ended. The first three are a run's; its checks passing is `completed`. */
export const FinishedOutcome = z.enum([
  "completed",
  "failed",
  "interrupted",
  "checksFailed",
  /** Checks started by hand. */
  "checksPassed",
]);
export type FinishedOutcome = z.infer<typeof FinishedOutcome>;

/** A follow-up the entry's thread owns that hasn't fired yet (followups.md §7). */
export const DeskWaitingFollowUp = z.object({
  followUpId: FollowUpId,
  /** The thread it watches, and that thread's title now. */
  threadId: ThreadId,
  title: z.string(),
  /** = `FollowUpWhen` (declared here too: importing project-config.ts would be a cycle). */
  when: z.enum(["finished", "checksPassed", "afterDelay"]),
  dueAt: Iso.optional(),
});
export type DeskWaitingFollowUp = z.infer<typeof DeskWaitingFollowUp>;

export const DeskEntry = z.object({
  id: z.string(),
  hostId: HostId,
  /**
   * 1 needsYou, 2 failedChecks, 3 readyToReview, 4 running. A `finished` entry is 2 when it went
   * wrong, else 3.
   */
  bucket: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  kind: z.enum([
    "question",
    "approval",
    "childLaunch",
    "runControl",
    "deliveryUnknown",
    "queueHeld",
    "checkoutQuarantined",
    "spendingLimit",
    "providerSignedOut",
    "childResultsHeld",
    "checksFailed",
    "readyToReview",
    "running",
    "followUpWaiting",
    "finished",
  ]),
  projectId: ProjectId,
  taskId: TaskId.optional(),
  threadId: ThreadId.optional(),
  parentThreadId: ThreadId.optional(),
  title: z.string(),
  detail: z.string(),
  /** Ordering: bucket, then `since` ascending. */
  since: Iso,
  refs: z.object({
    requestId: RequestId.optional(),
    receiptId: ReceiptId.optional(),
    turnId: TurnId.optional(),
    queueEntryId: QueueEntryId.optional(),
    checkoutId: CheckoutId.optional(),
    budgetId: z.string().optional(),
  }),
  /**
   * The thread's waiting follow-ups, on its first entry (lowest bucket). A thread with nothing
   * else on the Desk gets a bucket-4 `followUpWaiting` entry that carries them.
   */
  waitingOn: z.array(DeskWaitingFollowUp).optional(),
  /**
   * On what needs the user (bucket 1): the thread was open in front of them since it came up
   * (`thread.seen`). It still waits, but isn't counted as new.
   */
  seen: z.boolean().optional(),
  /** On a `finished` entry: how. */
  outcome: FinishedOutcome.optional(),
});
export type DeskEntry = z.infer<typeof DeskEntry>;

/**
 * A thread's work that just ended: an agent's run with its checks, or checks started by hand. It's
 * what a notification says. The thread's `finished` Desk entry lasts until it's seen. One `id` is one event: the engine may
 * send it again (another check of the same run failed, a client reconnected), and a client that shows
 * it claims the id first.
 */
export const FinishedWork = z.object({
  /** The run's turn id; for checks started by hand, the id of the last check run that ended. */
  id: z.string().min(1),
  projectId: ProjectId,
  threadId: ThreadId,
  /** As on the thread's Desk entries. */
  title: z.string(),
  outcome: FinishedOutcome,
  /** What changed, how the checks went, or what went wrong; empty when there's nothing to add. */
  detail: z.string(),
  /** The Receipt that shows it. Absent: the conversation does. */
  receiptId: ReceiptId.optional(),
  at: Iso,
});
export type FinishedWork = z.infer<typeof FinishedWork>;

export const RelayStatus = z.object({
  configured: z.boolean(),
  helperPresent: z.boolean(),
  deployedSkills: Count,
  lastSync: z.object({ at: Iso, source: z.enum(["state.json", "syncNow"]) }).nullable(),
  libraryPath: z.string().optional(),
  defaultInvocation: z.string().optional(),
  manualMode: z.string().optional(),
  agents: z.partialRecord(
    ProviderId,
    z.object({
      enabled: z.boolean(),
      skillsDir: z.string().optional(),
      globalFilePath: z.string().optional(),
    }),
  ),
  errors: z.array(z.string()),
});
export type RelayStatus = z.infer<typeof RelayStatus>;

export const ContextPreview = z.object({
  provider: ProviderId,
  isolated: z.boolean(),
  layers: z.array(
    z.object({
      kind: z.enum(["globalInstructions", "projectInstructions", "localInstructions", "injected"]),
      path: z.string(),
      origin: z.enum(["native", "injected"]),
      bytes: Count,
      digest: Sha256Hex,
      truncated: z.boolean(),
    }),
  ),
  skills: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      path: z.string(),
      realPath: z.string(),
      origin: z.enum(["relay", "user", "project", "builtin"]),
      invocation: z.enum(["auto", "manual"]),
      visibility: z.enum(["native", "injected", "hidden"]),
      duplicateOf: z.string().optional(),
    }),
  ),
  /** Caps: 128 KiB per file, 256 KiB total. */
  injectedBytes: Count,
  problems: z.array(
    z.object({
      kind: z.enum(["duplicate", "nameConflict", "unreadable", "overCap"]),
      detail: z.string(),
    }),
  ),
});
export type ContextPreview = z.infer<typeof ContextPreview>;
