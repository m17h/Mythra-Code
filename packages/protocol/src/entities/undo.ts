// Undo this turn (decisions/0010, protocol.md §6 "Undo this turn").
import { z } from "zod";
import { ReceiptId, SnapshotId, ThreadId, TurnId } from "../ids.ts";
import { Count, GitOid } from "../primitives.ts";

export const UNDO_LIMITS = {
  /** Files `undo.preview` lists; `totalFiles` and `totalKept` count them all. */
  previewFiles: 200,
};

/**
 * What an undo notice (`notice: "undo"`) records, for Redo. The notice is written before any file
 * is touched (`running`), then settles: `done`; `failed` (nothing changed); `partial` (undo stopped
 * partway and couldn't put the files back); `interrupted` (the engine stopped during it). Redo
 * takes `done`, `partial` and `interrupted` back to the backup, and the notice becomes `redone`.
 */
export const UndoRecord = z.object({
  /** The turn whose start the files went back to. */
  turnId: TurnId,
  /** What the checkout held just before: Redo puts the undone files back from it. */
  backupSnapshotId: SnapshotId,
  /** Once `done`: the undone files as undo left them. Redo refuses once any of them changed. */
  afterTree: GitOid.optional(),
  /** The merge, rebase, cherry-pick or revert undo called off, as a Git object: Redo puts it back. */
  merge: GitOid.optional(),
  /** The thread's Receipt before the undo, when undo went back to an earlier one: Redo returns to it. */
  receiptBefore: z
    .object({ id: ReceiptId, review: z.enum(["unreviewed", "reviewed", "kept", "discarded"]) })
    .optional(),
  state: z.enum(["running", "done", "failed", "partial", "interrupted", "redone"]),
});
export type UndoRecord = z.infer<typeof UndoRecord>;

export const UndoFile = z.object({
  path: z.string(),
  /** What undo does to it: brings a removed file back, removes a new one, or changes it back. */
  change: z.enum(["restore", "remove", "revert"]),
  /** Also changed outside the thread's turns (by hand, say): undo replaces that too. */
  edited: z.boolean(),
  /** Has changes staged in Git's index, which undo leaves staged. */
  staged: z.boolean(),
});
export type UndoFile = z.infer<typeof UndoFile>;

/** What `turn.undo` would do right now. */
export const UndoPreview = z.object({
  /** Opaque; `turn.undo` refuses with STALE_SOURCE once the thread ran or its files changed. */
  previewId: z.string(),
  threadId: ThreadId,
  turnId: TurnId,
  /** Files undo changes, up to `UNDO_LIMITS.previewFiles`, edited ones first. */
  files: z.array(UndoFile),
  totalFiles: Count,
  /** Of `totalFiles`, how many were also changed outside the turns, and how many are staged. */
  edited: Count,
  staged: Count,
  /** Files changed since the turn started, but not by this thread's turns: left as they are. */
  kept: z.array(z.string()),
  totalKept: Count,
  /** The thread's later turns whose changes are undone too. */
  laterTurns: Count,
  /** What these turns began in Git and didn't finish: undo calls it off. */
  callsOff: z.enum(["merge", "rebase", "cherry-pick", "revert"]).optional(),
  /** HEAD moved since the turn started (an unfinished rebase aside). Commits stay. */
  headMoved: z.boolean(),
  /** Why `turn.undo` is refused right now, or null. */
  blocked: z.enum(["turn", "checks", "run", "subagent", "busy"]).nullable(),
});
export type UndoPreview = z.infer<typeof UndoPreview>;
