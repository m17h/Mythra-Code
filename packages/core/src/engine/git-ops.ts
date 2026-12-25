// Git operations a command runs on a checkout (Keep, removal, undo, Land, a plan's tick): the Git-op
// writer lease taken and released inside a thread step (lifecycle.md §6: never waits, refused while
// another writer holds the checkout), and Git failures mapped to protocol errors.
import { isGitError } from "@mythra/git";
import type { Checkout } from "@mythra/protocol";
import { reduceLease } from "../lifecycle/lease.ts";
import type { Store } from "../store/store.ts";
import { EngineError, invalidState } from "./errors.ts";
import { applyLease, heldByOwnGroup, leaseState, leaseView, loadLeaseRow } from "./leases.ts";
import type { ThreadStep } from "./view.ts";

export type GitOp = "keep" | "remove" | "undo" | "land" | "tick" | "commit";

/** L1/L6 for a Git op: taken now, or refused with who holds the checkout. */
export async function acquireGitOp(
  s: ThreadStep,
  store: Store,
  c: Checkout,
  op: GitOp,
  opId: string,
): Promise<void> {
  const prev = leaseState(await loadLeaseRow(store, c.identity));
  const event = { type: "acquire" as const, holder: { kind: "gitOp" as const, op, opId } };
  if (prev.state === "quarantined") {
    throw new EngineError(
      "CHECKOUT_QUARANTINED",
      "a provider from before a restart may still write here",
    );
  }
  if (heldByOwnGroup(prev, s.thread.id)) {
    throw new EngineError("THREAD_BUSY", "a sub-agent is still working in this checkout");
  }
  if (prev.state !== "free" || !reduceLease(prev, event).ok) {
    const shared = prev.shared.runSessions + prev.shared.terminals > 0;
    const what = prev.writer
      ? "another writer holds this checkout"
      : shared
        ? "a Run session or terminal is open in this checkout"
        : "this checkout is busy";
    throw new EngineError("LEASE_BUSY", what, { details: { holder: leaseView(prev) } });
  }
  await applyLease(s, store, c, event);
}

/**
 * Frees the Git-op lease `opId` took, and only that one: a no-op when recovery already freed it, or
 * when another op (also one of the same kind) holds the checkout now. Wakes turns waiting for it.
 */
export async function releaseGitOp(
  s: ThreadStep,
  store: Store,
  c: Checkout,
  opId: string,
  wake: (identity: string) => void,
): Promise<void> {
  const r = await applyLease(s, store, c, { type: "release", holderId: opId }).catch(() => null);
  if (r?.effects.some((e) => e.type === "wakeWaiters")) {
    s.tx.afterCommit(() => wake(c.identity));
  }
}

/**
 * A Git failure as the protocol reports it; refusals the user can act on keep their meaning. With
 * `threadId`, a lock in the way comes with the thread to remove it through (`git.removeLock`).
 */
export function fromGitError(err: unknown, threadId?: string): EngineError {
  if (!isGitError(err)) {
    return err instanceof EngineError
      ? err
      : new EngineError("INTERNAL", String(err), { retryable: true, cause: err });
  }
  switch (err.code) {
    case "dirty":
      return invalidState("dirty", "the worktree has uncommitted changes");
    case "head-moved":
      return invalidState("headMoved", err.message);
    case "not-owned":
      return invalidState("notOwned", "Mythra didn't create this worktree, so it won't remove it");
    default:
      return new EngineError("GIT_FAILED", err.message, {
        details: {
          command: `git ${err.args.find((a) => !a.startsWith("-")) ?? ""}`.trim(),
          stderrTail: err.stderr.slice(-2000),
          ...(err.lockFile === null ? {} : { lock: err.lockFile, threadId }),
        },
        cause: err,
      });
  }
}
