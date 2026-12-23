// A Git operation on a project's own folder that no thread asked for (setting up Git, "Commit them
// first"): the folder's Git-op lease, taken and released on the global lane. It's the same lease row a
// turn there takes, by the folder's real path, so neither starts under the other (lifecycle.md §6).
import { FREE_LEASE, reduceLease } from "../lifecycle/lease.ts";
import type { EngineCore } from "./core.ts";
import { EngineError } from "./errors.ts";
import type { GitOp } from "./git-ops.ts";
import { applyLease, type LeaseStep, leaseState, leaseView, loadLeaseRow } from "./leases.ts";
import { iso } from "./support.ts";
import { putAggregate, Tx } from "./tx.ts";

/** Changes the lease in one transaction of its own; every checkout of that folder shows it. */
async function step(core: EngineCore, fn: (s: LeaseStep) => Promise<void>): Promise<void> {
  await core.global.run(async () => {
    const tx = new Tx();
    await fn({
      tx,
      at: iso(core.ports.clock.now()),
      view: { checkout: null },
      setCheckout: () => {},
      track: () => {},
      put: (kind, c) => putAggregate(tx, kind, c, c.rev),
    });
    await core.commit(tx);
  });
}

/** Runs `fn` while nothing else works in the folder at `path`; refused when something does. */
export async function withFolderLease<T>(
  core: EngineCore,
  path: string,
  op: GitOp,
  opId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const { store } = core;
  const at = { identity: await core.ports.git.realPath(path) };
  await step(core, async (s) => {
    const prev = leaseState(await loadLeaseRow(store, at.identity));
    const event = { type: "acquire" as const, holder: { kind: "gitOp" as const, op, opId } };
    if (prev.state !== FREE_LEASE.state || !reduceLease(prev, event).ok) {
      throw new EngineError(
        prev.state === "quarantined" ? "CHECKOUT_QUARANTINED" : "LEASE_BUSY",
        "Something is working in the project folder right now. Try again when it's done.",
        { details: { holder: leaseView(prev) } },
      );
    }
    await applyLease(s, store, at, event);
  });
  try {
    return await fn();
  } finally {
    // The row records a Git op by its name, which is its holder id once read back.
    await step(core, async (s) => {
      const r = await applyLease(s, store, at, { type: "release", holderId: op });
      if (r.effects.some((e) => e.type === "wakeWaiters")) {
        s.tx.afterCommit(() => core.wakeLeaseWaiters(at.identity));
      }
    }).catch((err) => core.log(`releasing ${path} failed`, err));
  }
}
