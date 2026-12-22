// Plans (PLAN M5, product.md §2.23, protocol.md §6 "Plans"): a Markdown file of the project whose
// checkbox items show as a board and can be sent to agents. The engine reads the file from the
// project folder. The one thing it ever writes to it is an item's tick, on the branch the item's
// work landed on.
import { z } from "zod";
import { TaskId } from "../ids.ts";
import { Count, GitOid, Iso } from "../primitives.ts";
import { Thread } from "./threads.ts";

export const PLAN_LIMITS = {
  /** The largest file read as a plan. */
  fileBytes: 1024 * 1024,
  /** Most plan files `plan.list` returns. */
  files: 50,
  /** Most items one `plan.dispatch` sends: each is a worktree and an agent run. */
  batch: 10,
  /** Longest note added to every item of a dispatch. */
  noteChars: 8_000,
};

/** Relative to the project folder, `/`-separated, never absolute and never with a `..` segment. */
export const PlanPath = z.string().min(1).max(1024);

/** A Markdown file with checkbox items. */
export const PlanFile = z.object({
  path: PlanPath,
  /** Its first level 1 heading. */
  title: z.string().nullable(),
  items: Count,
  checked: Count,
});
export type PlanFile = z.infer<typeof PlanFile>;

/** A heading of the plan. Items point at it by index. */
export const PlanSection = z.object({
  /** Markdown, as written. */
  title: z.string(),
  level: z.int().min(1).max(6),
  /** The headings it's under and its own, outermost first, without the document's title. */
  path: z.array(z.string()),
  /** The first paragraph under it, on one line ("Deliverable: …"); "" when none. */
  intro: z.string(),
});
export type PlanSection = z.infer<typeof PlanSection>;

export const PlanItem = z.object({
  /** Names the item in this revision of the plan: its ID when no other item has it. */
  key: z.string(),
  /** The ID it's written with ("M5.1"). */
  id: z.string().nullable(),
  /** Marked `[P]`: can run beside the others marked so. */
  parallel: z.boolean(),
  /** Leading tags: "PC", "Mac". */
  tags: z.array(z.string()),
  checked: z.boolean(),
  /** Markdown on one line, without the ID, `[P]` and tags. */
  text: z.string(),
  /** Of everything it says, sub-items included. `plan.dispatch` refuses an item that says something else. */
  digest: z.string(),
  /** Index in `PlanBoard.sections`; null before the first heading. */
  section: Count.nullable(),
  /** Index in `PlanBoard.items` of the item it's nested in. */
  parent: Count.nullable(),
  /** 1-based. */
  line: z.int().positive(),
});
export type PlanItem = z.infer<typeof PlanItem>;

/** What finds an item again after its plan was edited, reordered or renumbered (packages/plans). */
export const PlanAnchor = z.object({
  id: z.string().optional(),
  text: z.string(),
  digest: z.string(),
  /** The headings and items it was under, in words. */
  place: z.string(),
  /** Its neighbours' hashes, and how many others said the same: they tell repeats apart. */
  before: z.string().optional(),
  after: z.string().optional(),
  twins: Count.optional(),
});
export type PlanAnchor = z.infer<typeof PlanAnchor>;

/** The plan item a task was made from (`Task.planItem`). */
export const TaskPlanItem = z.object({
  path: PlanPath,
  /** `PlanBoard.revision` when it was sent. */
  revision: z.string(),
  item: PlanAnchor,
  /** What became of the item once its work landed: ticked, or left open because the user said so. */
  settled: z
    .object({
      as: z.enum(["ticked", "left"]),
      /** The commit that ticked it; absent when it was ticked already. */
      commit: GitOid.optional(),
      at: Iso,
    })
    .optional(),
});
export type TaskPlanItem = z.infer<typeof TaskPlanItem>;

/**
 * An item and the task that does it. `active`: it's with an agent. `landed`: its work is on the
 * user's branch and the item isn't ticked yet. `done`: ticked since.
 */
export const PlanLink = z.object({
  taskId: TaskId,
  /** The attempt that landed, else the one that moved last. */
  thread: Thread,
  state: z.enum(["active", "landed", "done"]),
  /** `PlanItem.key` in this revision; null when the plan doesn't have the item any more. */
  item: z.string().nullable(),
  /** What it said when it was sent. */
  id: z.string().nullable(),
  text: z.string(),
});
export type PlanLink = z.infer<typeof PlanLink>;

export const PlanBoard = z.object({
  path: PlanPath,
  title: z.string().nullable(),
  /** The version of the file these items were read from. */
  revision: z.string(),
  sections: z.array(PlanSection),
  items: z.array(PlanItem),
  /** The latest first. At most one per item. */
  links: z.array(PlanLink),
  /** Why no item can be sent from here (the project isn't a Git repository), or null. */
  blocked: z.string().nullable(),
});
export type PlanBoard = z.infer<typeof PlanBoard>;

/** An item that `plan.dispatch` didn't start, and why, in a sentence the UI shows as it is. */
export const PlanRefusal = z.object({ key: z.string(), reason: z.string() });
export type PlanRefusal = z.infer<typeof PlanRefusal>;

/**
 * What `plan.tick` would write right now, on the branch the work landed on: the item's box, and
 * those of its open sub-items. `ready`: the very item that was sent, still open. `decision`: it can
 * be ticked, but there's something to look at first (`reasons`), so `plan.tick` needs `accept`.
 * `choose`: several items could be it; ask again with one of `choices`. `ticked`: nothing to do.
 * `blocked`: it can't be ticked now.
 */
export const PlanTickPreview = z.object({
  /** Opaque; `plan.tick` refuses with STALE_SOURCE once any of this would be different. */
  previewId: z.string(),
  taskId: TaskId,
  path: PlanPath,
  /** The branch the work landed on; null when nothing landed. */
  branch: z.string().nullable(),
  state: z.enum(["ready", "decision", "choose", "ticked", "blocked"]),
  /** Sentences the UI shows as they are. */
  reasons: z.array(z.string()),
  /** The item as the branch has it now. */
  item: PlanItem.pick({ key: true, id: true, text: true, line: true }).nullable(),
  /** What it said when it was sent, when it says something else now. */
  was: z.string().nullable(),
  /** The exact change, as a unified diff; null unless `ready` or `decision`. */
  patch: z.string().nullable(),
  choices: z.array(PlanItem.pick({ key: true, id: true, text: true, line: true, checked: true })),
});
export type PlanTickPreview = z.infer<typeof PlanTickPreview>;
