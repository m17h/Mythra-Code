// Plans: the board's queries, sending items to agents and ticking one after its work landed
// (protocol.md §4.3, §6 "Plans").
import { z } from "zod";
import {
  BindingInput,
  PLAN_LIMITS,
  PlanBoard,
  PlanFile,
  PlanPath,
  PlanRefusal,
  PlanTickPreview,
} from "../entities/index.ts";
import { ProjectId, TaskId, ThreadId, TurnId } from "../ids.ts";
import { Empty, GitOid } from "../primitives.ts";
import { command, none, query } from "./define.ts";

export const planCommands = {
  /**
   * Sends items to agents: each becomes its own task and thread in its own new worktree. One item
   * that can't start (changed since it was read, already with an agent, ticked) doesn't stop the
   * others; when none can, the command is refused.
   */
  "plan.dispatch": command(
    "send",
    none,
    z.object({
      projectId: ProjectId,
      path: PlanPath,
      /** As the board showed them. */
      items: z
        .array(z.object({ key: z.string().min(1), digest: z.string().min(1) }))
        .min(1)
        .max(PLAN_LIMITS.batch),
      binding: BindingInput,
      /** Added to every item's message. */
      note: z.string().max(PLAN_LIMITS.noteChars).optional(),
    }),
    z.object({
      started: z.array(
        z.object({
          key: z.string(),
          taskId: TaskId,
          threadId: ThreadId,
          /** Null when a reached spending limit holds the first message. */
          turnId: TurnId.nullable(),
        }),
      ),
      refused: z.array(PlanRefusal),
    }),
    "M5",
  ),
  /**
   * Ticks the item on the branch its work landed on, as one commit that holds exactly the preview's
   * patch. Never without `plan.tickPreview`'s answer: one that says `decision` needs `accept`.
   */
  "plan.tick": command(
    "host",
    none,
    z.object({
      taskId: TaskId,
      previewId: z.string().min(1),
      /** The user's pick when the preview said `choose`. */
      item: z.string().min(1).optional(),
      accept: z.boolean().optional(),
    }),
    /** Null when it was ticked already. */
    z.object({ commit: GitOid.nullable() }),
    "M5",
  ),
  /** The user's other answer: the item stays open, and can be sent again. Writes no file. */
  "plan.leaveOpen": command("host", none, z.object({ taskId: TaskId }), Empty, "M5"),
} as const;

export const planQueries = {
  /** The project's Markdown files with checkbox items, the likeliest plan first. */
  "plan.list": query(
    z.object({ projectId: ProjectId }),
    z.object({ plans: z.array(PlanFile) }),
    "M5",
  ),
  "plan.read": query(z.object({ projectId: ProjectId, path: PlanPath }), PlanBoard, "M5"),
  "plan.tickPreview": query(
    /** `item`: a key from `choices`. */
    z.object({ taskId: TaskId, item: z.string().min(1).optional() }),
    PlanTickPreview,
    "M5",
  ),
} as const;
