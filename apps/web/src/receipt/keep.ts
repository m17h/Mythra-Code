// Keep's state on a Receipt (product.md §2.9): available → committing → kept | failed, with the
// reason shown. An attempt that changed no files has nothing to keep, so Keep isn't offered (the
// engine refuses it too: never an empty commit). Every input is something the engine reported
// (the thread's review state, its active turn, the check runs, the Receipt's files) or the one
// Keep command this window has in flight; nothing is inferred from a timer.
import type { EntityOf } from "@mythra/client";

type Thread = EntityOf<"thread">;
type CheckRun = EntityOf<"checkRun">;

export type KeepState =
  | { phase: "available" }
  /** The Keep command is in flight: no second one can start. */
  | { phase: "committing" }
  | { phase: "kept"; commit: string | undefined }
  /** The engine refused or Git failed; the reason is the engine's. Keep can be tried again. */
  | { phase: "failed"; reason: string }
  /** Keep can't start now, and why, in the engine's terms. */
  | { phase: "blocked"; reason: string }
  /** The attempt changed no files: there is nothing to commit, so Keep isn't offered. */
  | { phase: "nothing" }
  | { phase: "discarded" };

const LIVE_CHECK = new Set(["queued", "preparing", "running", "verifying"]);

export function keepState(o: {
  thread: Pick<Thread, "review" | "keptCommit" | "activeTurnId" | "state" | "latestReceiptId">;
  receiptId: string;
  /** How many files the Receipt shows changed. */
  changedFiles: number;
  checkRuns: readonly Pick<CheckRun, "status">[];
  /** The engine accepts host commands from this window right now. */
  canCall: boolean;
  committing: boolean;
  /** The last Keep's refusal, if it was refused. */
  error: string | undefined;
}): KeepState {
  const t = o.thread;
  if (t.review === "kept") return { phase: "kept", commit: t.keptCommit };
  if (t.review === "discarded") return { phase: "discarded" };
  if (o.committing) return { phase: "committing" };
  if (t.state !== "open") {
    return {
      phase: "blocked",
      reason: t.state === "handedOff" ? "This attempt was handed off" : "This attempt is archived",
    };
  }
  if (t.latestReceiptId !== o.receiptId) {
    return { phase: "blocked", reason: "A newer Receipt replaced this one" };
  }
  if (t.activeTurnId) return { phase: "blocked", reason: "The agent is working in this attempt" };
  if (o.checkRuns.some((c) => LIVE_CHECK.has(c.status))) {
    return { phase: "blocked", reason: "Checks are still running" };
  }
  if (!o.canCall) return { phase: "blocked", reason: "Waiting for the engine" };
  if (o.changedFiles === 0) return { phase: "nothing" };
  if (o.error) return { phase: "failed", reason: o.error };
  return { phase: "available" };
}

/** Keep, Discard and Mark reviewed are open only while nothing else is being decided. */
export function canStart(s: KeepState): boolean {
  return s.phase === "available" || s.phase === "failed" || s.phase === "nothing";
}

/**
 * Keep's draft commit message: the Receipt's, with the thread's own title (generated, or the
 * user's) as the subject, even one written after the Receipt was built. The request's first line,
 * which the Receipt falls back to, stays only while the thread has no title of its own.
 */
export function keepDraft(
  keepMessage: string | undefined,
  thread: Pick<Thread, "title" | "titleSource">,
): string {
  const title = thread.title.trim();
  if (!keepMessage) return title;
  const own = thread.titleSource === "generated" || thread.titleSource === "user";
  if (!own || !title) return keepMessage;
  const end = keepMessage.indexOf("\n");
  return end < 0 ? title : `${title}${keepMessage.slice(end)}`;
}
