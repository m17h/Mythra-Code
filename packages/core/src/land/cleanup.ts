// After Land: the attempt's worktree and branch go, but only when that's safe, and the retention
// inventory records what was removed and what was kept. Safe means: nothing uncommitted, the branch
// really merged (an ancestor, or its work there by squash or rebase), no turn, sub-agent or queued
// send in the folder, no Run session or terminal open in it. The lease is checked by resolved path
// (the checkout's identity); Land holds its Git-op lease, so no turn or sub-agent works there
// meanwhile (lifecycle.md I-L6). Anything else keeps both, and says why.
import { existsSync } from "node:fs";
import { isGitError, mergedInto, readStatus, resolveCommit } from "@mythra/git";
import type { Checkout, LandInventory, LandInventoryEntry, ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { leaseState, loadLeaseRow } from "../engine/leases.ts";
import { parseDocs } from "../engine/rows.ts";
import type { Landable } from "./facts.ts";
import { plural } from "./words.ts";

export interface Cleanup {
  /** The worktree and its branch were removed. */
  cleaned: boolean;
  inventory: LandInventory;
}

export interface CleanupTarget {
  /** Where the work should be: a ref or a commit (the remote base, after a pull request). */
  into: string;
  /** How to name it: `main`, `origin/main`. */
  intoName: string;
  /** A pull request's remote branch and the pull request, which stay. */
  pr?: { remote: string; branch: string; number?: number; url?: string };
}

/** Why the worktree has to stay right now, or null when removing it is safe. */
export async function keepReason(
  core: EngineCore,
  x: Landable,
  t: CleanupTarget,
): Promise<string | null> {
  const c = x.checkout;
  const lease = leaseState(await loadLeaseRow(core.store, c.identity));
  if (lease.shared.runSessions + lease.shared.terminals > 0) {
    return "A Run session or terminal is open in it.";
  }
  // Land holds the checkout's lease, so no turn or sub-agent works here now; one may be waiting.
  const queued = await core.store.get(
    `SELECT 1 FROM threads t JOIN checkouts c ON c.id = t.checkout_id
      WHERE c.identity = ? AND EXISTS (SELECT 1 FROM queue_entries q WHERE q.thread_id = t.id
        AND q.state IN ('pending', 'held', 'dispatching')) LIMIT 1`,
    [c.identity],
  );
  if (queued) return "A message is waiting to run in it.";
  const git = core.ports.land.git;
  const dirty = await readStatus(git, c.path);
  if (dirty.length > 0) {
    const names = dirty.slice(0, 3).map((e) => e.path);
    return `It has uncommitted changes (${names.join(", ")}${dirty.length > 3 ? ", …" : ""}).`;
  }
  const tip = await resolveCommit(git, x.repo, `refs/heads/${x.branch}`).catch(() => null);
  if (tip && !(await mergedInto(git, x.repo, { tip, target: t.into }))) {
    return `Its branch has commits that aren't on ${t.intoName}.`;
  }
  return null;
}

/**
 * Removes the worktree and its branch when `keepReason` finds nothing, and takes the inventory. The
 * caller holds the checkout's Git-op lease, so no turn or check starts meanwhile.
 */
export async function cleanUp(core: EngineCore, x: Landable, t: CleanupTarget): Promise<Cleanup> {
  const c = x.checkout;
  const why = await keepReason(core, x, t);
  const removed: LandInventoryEntry[] = [];
  const kept: LandInventoryEntry[] = [];
  if (why) {
    kept.push({ kind: "worktree", label: "Worktree folder", detail: `${c.path}. ${why}` });
    kept.push({ kind: "branch", label: `Branch ${x.branch}`, detail: "Kept with its worktree." });
  } else {
    // No turn runs here, but an idle provider process may still sit in the folder.
    // quirk: PLATFORM-028
    const threads = await core.store.all<{ id: ThreadId }>(
      `SELECT t.id FROM threads t JOIN checkouts c ON c.id = t.checkout_id WHERE c.identity = ?`,
      [c.identity],
    );
    await Promise.all(threads.map((th) => core.actor(th.id).runner.closeIdle()));
    const r = await core.ports.git
      .removeWorktree({ repo: x.repo, path: c.path, discardUncommitted: false, mergedInto: t.into })
      .catch((err: unknown) => {
        // Already gone (removed by hand): nothing to free.
        if (isGitError(err, "not-found")) {
          return { freedBytes: 0, branch: { name: x.branch, deleted: false, keptReason: "" } };
        }
        throw err;
      });
    removed.push({
      kind: "worktree",
      label: "Worktree folder",
      detail: c.path,
      bytes: r.freedBytes,
    });
    if (r.branch.deleted) {
      removed.push({
        kind: "branch",
        label: `Branch ${x.branch}`,
        detail: `Its work is on ${t.intoName}.`,
      });
    } else if (r.branch.keptReason) {
      kept.push({ kind: "branch", label: `Branch ${x.branch}`, detail: r.branch.keptReason });
    }
    await markRemoved(core, x);
  }
  if (t.pr) {
    kept.push({
      kind: "remoteBranch",
      label: `${t.pr.remote}/${t.pr.branch}`,
      detail: "Mythra never deletes remote branches; GitHub can, when the pull request merges.",
    });
    if (t.pr.number !== undefined) {
      kept.push({
        kind: "pullRequest",
        label: `Pull request #${t.pr.number}`,
        detail: t.pr.url ?? "",
      });
    }
  }
  kept.push(...(await alwaysKept(core, c)));
  return { cleaned: !why, inventory: { removed, kept } };
}

/**
 * The inventory of a Land that landed but whose cleanup the engine died before or in: recovery only
 * looks at what's left and removes nothing. `began`: the cleanup had, so a missing worktree is one
 * it removed.
 */
export async function cutInventory(
  core: EngineCore,
  x: Landable,
  began: boolean,
): Promise<Cleanup> {
  const gone = began && !existsSync(x.checkout.path);
  const removed: LandInventoryEntry[] = [];
  const kept: LandInventoryEntry[] = [];
  const cut = "The engine stopped before it was removed.";
  const { path } = x.checkout;
  if (gone) {
    removed.push({ kind: "worktree", label: "Worktree folder", detail: path });
    await markRemoved(core, x);
  } else {
    kept.push({ kind: "worktree", label: "Worktree folder", detail: `${path}. ${cut}` });
  }
  const tip = await resolveCommit(core.ports.land.git, x.repo, `refs/heads/${x.branch}`).catch(
    () => null,
  );
  if (tip) kept.push({ kind: "branch", label: `Branch ${x.branch}`, detail: cut });
  kept.push(...(await alwaysKept(core, x.checkout)));
  return { cleaned: gone, inventory: { removed, kept } };
}

/** What Land never removes. */
async function alwaysKept(core: EngineCore, c: Checkout): Promise<LandInventoryEntry[]> {
  const kept: LandInventoryEntry[] = [];
  const snaps = await core.store.get<{ n: number }>(
    "SELECT count(*) AS n FROM snapshots WHERE checkout_id = ?",
    [c.id],
  );
  if (snaps && snaps.n > 0) {
    kept.push({
      kind: "snapshots",
      label: plural(snaps.n, "snapshot"),
      detail:
        "Private refs for this thread's Receipts and Undo; snapshot cleanup removes them once nothing uses them.",
    });
  }
  kept.push({
    kind: "transcript",
    label: "This thread and its transcript",
    detail: "They stay until you delete the thread.",
  });
  return kept;
}

/** Every checkout row of the folder is marked removed; the rows stay for history. */
async function markRemoved(core: EngineCore, x: Landable): Promise<void> {
  await core.actor(x.view.thread.id).step(async (s) => {
    const rows = parseDocs<Checkout>(
      await core.store.all("SELECT doc FROM checkouts WHERE identity = ?", [x.checkout.identity]),
    );
    for (const c of rows) {
      if (c.removedAt) continue;
      if (c.id === s.view.checkout?.id) {
        s.setCheckout({ ...s.view.checkout, removedAt: s.at });
      } else {
        s.track("checkout", c);
        s.put("checkout", { ...c, removedAt: s.at });
      }
    }
  });
}
