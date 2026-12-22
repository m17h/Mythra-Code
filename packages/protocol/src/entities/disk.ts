// What Mythra's own folders take on disk (M4.6, product.md §2.8, protocol.md §5.10b): the worktrees
// it made, the throwaway copies its checks and second opinions work in, and the snapshots it keeps in
// each project's Git data. The engine measures in the background and keeps the last sizes, so
// everything here says what was found when it last looked, never what the user must wait for.
import { z } from "zod";
import { CheckoutId, ProjectId, ThreadId } from "../ids.ts";
import { Count, Iso, Rev } from "../primitives.ts";

/**
 * What they take together. A file the folder shares with another place on the disk (a hard link, as
 * pnpm makes from its store) isn't counted: removing the folder wouldn't free it.
 */
export const DiskUsage = z.object({
  worktrees: z.object({ count: Count, bytes: Count }),
  /** Reproduction checks' and second opinions' copies. Each goes when it ends, so mostly 0. */
  copies: z.object({ bytes: Count }),
  /** Files only Mythra's snapshots keep in the projects' Git data (Undo, Receipts, comparisons). */
  snapshots: z.object({ bytes: Count }),
  /** Worktrees nobody has measured yet: the sizes above are then a lower bound. */
  unmeasured: Count,
  /** True when a folder was too big to count to its end: the sizes are a lower bound too. */
  atLeast: z.boolean(),
  /** What a worktree of a project usually takes: the median of the ones measured. */
  typical: z.array(z.object({ projectId: ProjectId, bytes: Count })),
  /** The same over every project, for one without a worktree yet; null while nothing is measured. */
  typicalBytes: Count.nullable(),
  /** Free space on the drive new worktrees go to; null when the system didn't say. */
  freeBytes: Count.nullable(),
  measuring: z.boolean(),
  /** When the last measurement ended; null before the first. */
  measuredAt: Iso.nullable(),
});
export type DiskUsage = z.infer<typeof DiskUsage>;

/**
 * What became of the work in a worktree, from the thread that owns it (a sub-agent's: the thread it
 * works for). `landed`, `handedOff`, `discarded` and `archived` are done with; `kept` is kept and
 * not landed; `open` is everything else.
 */
export const DiskWork = z.enum(["landed", "handedOff", "discarded", "archived", "kept", "open"]);
export type DiskWork = z.infer<typeof DiskWork>;

/** One worktree Mythra made, as the cleanup list shows it. */
export const DiskFolder = z.object({
  checkoutId: CheckoutId,
  /** `disk.clean` refuses a worktree that changed since. */
  rev: Rev,
  threadId: ThreadId,
  projectId: ProjectId,
  title: z.string(),
  /** A sub-agent works in it, not the thread itself. */
  subagent: z.boolean(),
  path: z.string(),
  branch: z.string().nullable(),
  /** Null until it's measured. */
  bytes: Count.nullable(),
  work: DiskWork,
  /** Why it has to stay, as a sentence the UI shows as it is; null when cleanup can remove it. */
  stays: z.string().nullable(),
});
export type DiskFolder = z.infer<typeof DiskFolder>;
