// A task's attempts (M4.3): A, B, … are threads on the same task, from the same starting files. The
// `task` topic brings them with their latest Receipts, so whoever shows them opens it (useTask).
import type { EntityOf } from "@mythra/client";
import { useMemo } from "react";
import { useCanCall } from "../data/commands.ts";
import { useSelector } from "../data/hooks.ts";
import { useCapability } from "../thread-about/data.ts";

type Thread = EntityOf<"thread">;
type DeskEntry = EntityOf<"deskEntry">;

/** The threads that are attempts at one task, oldest first. A sub-agent's work is its parent's. */
export function attemptsOf(threads: Iterable<Thread>, taskId: string | undefined): Thread[] {
  return [...threads]
    .filter((t) => t.taskId === taskId && t.lineage.kind !== "child" && !t.removedAt)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

export function useAttempts(taskId: string | undefined): readonly Thread[] {
  const threads = useSelector((s) => s.entities.thread);
  return useMemo(() => attemptsOf(threads.values(), taskId), [threads, taskId]);
}

/**
 * Where an attempt stands, in a word: what the user decided, else what it's doing. Its Inbox entries
 * (`desk`) say whether its checks failed, so this never says "Ready to review" where the Inbox and
 * the sidebar show a failure.
 */
export function attemptState(t: Thread, desk: readonly DeskEntry[] = []): string {
  if (t.review === "kept") return "Kept";
  if (t.review === "discarded") return "Discarded";
  if (t.state === "handedOff") return "Handed off";
  switch (t.activity) {
    case "idle":
      if (!t.latestReceiptId) return "No Receipt yet";
      if (t.review === "reviewed") return "Reviewed";
      return desk.some((e) => e.kind === "checksFailed") ? "Checks failed" : "Ready to review";
    case "waitingOnYou":
      return "Needs you";
    case "queued":
      return "Queued";
    case "checking":
      return "Checking";
    case "held":
    case "unresolved":
      return "On hold";
    default:
      return "Working";
  }
}

/**
 * Whether Try another approach is offered for a thread, and open to this window. It needs Git and a
 * commit: the new attempt gets its own worktree. The engine has the last word.
 */
export function useCanTryAnother(thread: Thread | undefined): {
  offered: boolean;
  disabled: boolean;
} {
  const served = useCapability("tryAnother");
  const allowed = useCanCall("attempt.tryAnother");
  const project = useSelector((s) => thread && s.entities.project.get(thread.projectId));
  const git = project?.kind === "git" && project.hasCommit !== false;
  return {
    offered: served && git && !!thread && thread.lineage.kind !== "child",
    disabled: !allowed,
  };
}
