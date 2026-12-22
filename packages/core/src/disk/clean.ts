// `disk.clean` (protocol.md §5.10b): removes worktrees to free disk space, by the rules of Land's
// cleanup and with its retention inventory (decisions/0010). Nothing is forced and nothing is
// stopped: a folder with uncommitted changes, or that something works in, stays and says why, and so
// does a branch with commits no other branch has. Git removes only a worktree Mythra made (its marker
// is the proof). Each worktree commits on its own under its checkout's Git-op lease, so a resend
// after a crash finds what's gone already and goes on.
import type { CheckoutId, LandInventory, LandInventoryEntry } from "@mythra/protocol";
import { attemptTitle } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, invalidState, toEngineError } from "../engine/errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "../engine/git-ops.ts";
import { loadCheckout } from "../engine/rows.ts";
import { loadView } from "../engine/view.ts";
import { cleanUp } from "../land/cleanup.ts";
import { inUse, managedWorktrees, type Worktree } from "./folders.ts";

export interface CleanTarget {
  checkoutId: CheckoutId;
  rev: number;
}

export interface Cleaned {
  inventory: LandInventory;
  freedBytes: number;
}

const CHANGED = "Something changed in it since you looked. Look again, then remove it.";

export async function cleanWorktrees(
  core: EngineCore,
  targets: readonly CleanTarget[],
  o: { opId: string; stopping: () => boolean },
): Promise<Cleaned> {
  const removed: LandInventoryEntry[] = [];
  const kept: LandInventoryEntry[] = [];
  const all = await managedWorktrees(
    core.store,
    targets.map((t) => t.checkoutId),
  );
  for (const t of targets) {
    const w = all.find((x) => x.checkout.id === t.checkoutId);
    if (!w) continue; // gone already: a resend, or removed from somewhere else
    const label = attemptTitle(w.owner);
    try {
      if (o.stopping()) throw invalidState("stopping", "The engine is stopping.");
      const done = await cleanOne(core, w, t.rev, o.opId);
      for (const e of done.removed) removed.push(e.kind === "worktree" ? { ...e, label } : e);
      for (const e of done.kept) {
        if (e.kind === "worktree") kept.push({ ...e, label, detail: done.why ?? e.detail });
        else if (e.kind === "branch" && !done.why) kept.push(e);
      }
    } catch (err) {
      kept.push({ kind: "worktree", label, detail: reasonOf(err) });
    }
  }
  const freedBytes = removed.reduce((n, e) => n + (e.bytes ?? 0), 0);
  return { inventory: { removed, kept }, freedBytes };
}

/** A refusal as it was meant for the user; anything else says it's a failure. */
function reasonOf(err: unknown): string {
  if (!(err instanceof EngineError)) return `Couldn't remove it: ${toEngineError(err).message}`;
  if (err.code === "REVISION_CONFLICT") return CHANGED;
  if (err.code === "GIT_FAILED") return `Couldn't remove it: ${err.message}`;
  return err.message;
}

async function cleanOne(
  core: EngineCore,
  w: Worktree,
  rev: number,
  opId: string,
): Promise<LandInventory & { why: string | null }> {
  const { store } = core;
  const actor = core.actor(w.owner.id);
  const c = (
    await actor.step(async (s) => {
      // Its first thread may have moved to another checkout since (a hand-off): read it by itself.
      const now = await loadCheckout(store, w.checkout.id);
      if (!now || now.removedAt) throw invalidState("removed", "It was removed already.");
      checkRev(now.rev, rev);
      const busy = await inUse(store, now);
      if (busy) throw new EngineError("THREAD_BUSY", busy);
      await acquireGitOp(s, store, now, "remove", opId);
      return now;
    })
  ).value;
  try {
    const loaded = await loadView(store, w.owner.id);
    if (!loaded) throw invalidState("removed", "Its thread is gone.");
    const branch = c.branch ?? "";
    const x = { view: loaded.view, checkout: c, branch, repo: w.repo };
    const { cleaned, inventory } = await cleanUp(core, x, { into: null });
    if (cleaned) await say(core, w, inventory);
    const stuck = inventory.kept.find((e) => e.kind === "worktree");
    // Land's line leads with the path; here the row names the worktree, so only the reason counts.
    return { ...inventory, why: stuck ? stuck.detail.replace(`${c.path}. `, "") : null };
  } catch (err) {
    throw fromGitError(err);
  } finally {
    await actor.step((s) =>
      releaseGitOp(s, store, c, "remove", (identity) => core.wakeLeaseWaiters(identity)),
    );
  }
}

/** The thread says where its folder went: nothing can be sent there any more. */
async function say(core: EngineCore, w: Worktree, i: LandInventory): Promise<void> {
  const kept = i.kept.find((e) => e.kind === "branch");
  await core.actor(w.owner.id).step((s) => {
    s.addItem({
      type: "notice",
      turnId: null,
      notice: "info",
      text: `The worktree was removed to free disk space.${kept ? ` ${kept.label} was kept.` : ""}`,
    });
  });
}
