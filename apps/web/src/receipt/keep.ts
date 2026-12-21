// Keep's state on a Receipt (product.md §2.9): available → committing → kept | failed, with the
// reason shown. An attempt that changed no files has nothing to keep, so Keep isn't offered (the
// engine refuses it too: never an empty commit). Every input is something the engine reported
// (the thread's review state, its active turn, the check runs, its checkout's lease, the Receipt's
// files) or the one Keep command this window has in flight; nothing is inferred from a timer.
import type { EntityOf } from "@mythra/client";

type Thread = EntityOf<"thread">;
type CheckRun = EntityOf<"checkRun">;
type Lease = EntityOf<"checkout">["lease"];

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
  thread: Pick<
    Thread,
    "id" | "review" | "keptCommit" | "activeTurnId" | "state" | "latestReceiptId"
  >;
  receiptId: string;
  /** How many files the Receipt shows changed. */
  changedFiles: number;
  checkRuns: readonly Pick<CheckRun, "status">[];
  /** The lease on the attempt's checkout (lifecycle.md §6), when the checkout is known. */
  lease: Pick<Lease, "state" | "writer"> | undefined;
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
  const held = leaseReason(o.lease, t.id);
  if (held) return { phase: "blocked", reason: held };
  if (!o.canCall) return { phase: "blocked", reason: "Waiting for the engine" };
  if (o.changedFiles === 0) return { phase: "nothing" };
  if (o.error) return { phase: "failed", reason: o.error };
  return { phase: "available" };
}

/**
 * Who else holds the checkout, in words, or null when it's free. The attempt's own turn group still
 * holding it after its own turn ended is a sub-agent at work there: the group keeps the lease until
 * its last member ends, so Keep waits for it as the engine does.
 */
function leaseReason(lease: Pick<Lease, "state" | "writer"> | undefined, threadId: string) {
  if (!lease || lease.state === "free") return null;
  if (lease.state === "quarantined") {
    return "An agent from before a restart may still be writing here";
  }
  const w = lease.writer;
  if (w?.kind === "turnGroup") {
    return w.threadId === threadId
      ? "A sub-agent is still working in this checkout"
      : "Another thread's agent is working in this checkout";
  }
  if (w?.kind === "checkRun") return "Checks are running in this checkout";
  return "Another Git operation is using this checkout";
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
