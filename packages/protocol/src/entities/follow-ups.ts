// Launched threads and follow-ups (followups.md, PLAN M3.19). A launched thread is an ordinary
// top-level thread an agent started with `mythra_thread_launch`; `ThreadLaunch` is only its link to
// the launching thread. A `FollowUp` is owned by the launching thread: when its condition is met,
// the engine wakes that thread with the watched thread's outcome.
import { z } from "zod";
import { FollowUpId, LaunchId, ProjectId, ThreadId, TurnId } from "../ids.ts";
import { Count, Iso, Rev } from "../primitives.ts";
import { FollowUpWhen } from "./project-config.ts";
import { ThreadActivity, TurnStatus } from "./threads.ts";

export const ThreadLaunch = z.object({
  id: LaunchId,
  projectId: ProjectId,
  launcherThreadId: ThreadId,
  /** The run that called `mythra_thread_launch`. */
  launcherTurnId: TurnId,
  /** The launched, top-level thread. */
  threadId: ThreadId,
  /** 1 for a thread launched from a thread Morgan started; each launch from a launched thread adds 1. */
  chain: z.int().positive(),
  /** The follow-up created with the launch, if any. */
  followUpId: FollowUpId.optional(),
  createdAt: Iso,
});
export type ThreadLaunch = z.infer<typeof ThreadLaunch>;

/** `fired`: the condition was met and the wake is on its way; `done`: delivered (or dismissed). */
export const FollowUpStatus = z.enum(["waiting", "fired", "done", "cancelled"]);
export type FollowUpStatus = z.infer<typeof FollowUpStatus>;

/** Same meaning as `ChildTask.delivery`, without `acknowledged`. */
export const FollowUpDelivery = z.enum(["none", "pending", "claimed", "delivered", "disposed"]);
export type FollowUpDelivery = z.infer<typeof FollowUpDelivery>;

/** The watched thread as it was when the follow-up fired; this is what the wake reports. */
export const FollowUpOutcome = z.object({
  threadState: z.enum(["open", "handedOff", "archived"]),
  activity: ThreadActivity,
  lastTurnStatus: TurnStatus.nullable(),
  /** Its last `mythra_report`, else its last message, else the failure (16 KB at most). */
  summary: z.string(),
  source: z.enum(["report", "lastMessage", "failure", "none"]),
  truncated: z.boolean(),
});
export type FollowUpOutcome = z.infer<typeof FollowUpOutcome>;

export const FollowUp = z.object({
  id: FollowUpId,
  rev: Rev,
  projectId: ProjectId,
  /** The launching thread: the one woken when the follow-up fires. */
  ownerThreadId: ThreadId,
  ownerTurnId: TurnId,
  /** The thread it watches. */
  threadId: ThreadId,
  launchId: LaunchId.optional(),
  when: FollowUpWhen,
  /** `finished`: the watched thread's first turn (by seq) whose end counts. */
  afterTurnSeq: Count.optional(),
  /** `afterDelay`: when it fires. */
  dueAt: Iso.optional(),
  /** The agent's own note on what to check; repeated in the wake. */
  note: z.string().optional(),
  status: FollowUpStatus,
  cancelledBy: z.enum(["agent", "user"]).optional(),
  firedAt: Iso.optional(),
  /**
   * Its moment passed while the engine wasn't running, so it fired during recovery and its wake is
   * held for Morgan (Deliver or Dismiss), like every wake after a restart.
   */
  firedLate: z.boolean().optional(),
  outcome: FollowUpOutcome.optional(),
  delivery: FollowUpDelivery,
  createdAt: Iso,
  endedAt: Iso.optional(),
});
export type FollowUp = z.infer<typeof FollowUp>;

/** Statuses that never change again. */
export const FOLLOW_UP_TERMINAL = [
  "done",
  "cancelled",
] as const satisfies readonly FollowUpStatus[];
