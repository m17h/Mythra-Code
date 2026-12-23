// After Land: the attempt's worktree and branch go, but only when that's safe, and the retention
// inventory records what was removed and what was kept. Safe means: nothing uncommitted and no work
// its status hides, the branch really merged (an ancestor, or its work there by squash or rebase), no
// turn, sub-agent or queued send in the folder, no Run session or terminal open in it. The lease is
// checked by resolved path (the checkout's identity); Land holds its Git-op lease, so no turn or
// sub-agent works there meanwhile (lifecycle.md I-L6). Anything else keeps both, and says why. The
// disk budget's cleanup (disk/clean.ts, M4.6) removes worktrees by the same rules, for work that
// didn't land here.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { hiddenWork, isGitError, mergedInto, readStatus, resolveCommit } from "@mythra/git";
import type { Checkout, LandInventory, LandInventoryEntry, ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { leaseState, loadLeaseRow } from "../engine/leases.ts";
import { parseDocs } from "../engine/rows.ts";
import type { Landable } from "./facts.ts";
import { whyStopped } from "./record.ts";
import { plural } from "./words.ts";

export interface Cleanup {
  /** The worktree and its branch were removed. */
  cleaned: boolean;
  inventory: LandInventory;
}

export interface CleanupTarget {
  /**
   * Where the work landed: a ref or a commit (the remote base, after a pull request), and how to
   * name it (`main`, `origin/main`). Its branch has to be there, or both stay. Null when it didn't
   * land (M4.6): the folder goes, and a branch with commits no other branch has stays.
   */
  into: { ref: string; name: string } | null;
  /** A pull request's remote branch and the pull request, which stay. */
  pr?: { remote: string; branch: string; number?: number; url?: string };
}

/** Why the worktree has to stay right now, or null when removing it is safe. */
export async function keepReason(
  core: EngineCore,
  x: Landable,
  t: CleanupTarget,
): Promise<string | null> {
  const why = await folderReason(core, x.checkout, t.into?.ref);
  if (why || !t.into) return why;
  const git = core.ports.land.git;
  const tip = await resolveCommit(git, x.repo, `refs/heads/${x.branch}`).catch(() => null);
  if (tip && !(await mergedInto(git, x.repo, { tip, target: t.into.ref }))) {
    return `Its branch has commits that aren't on ${t.into.name}.`;
  }
  return null;
}

/** Why a worktree's folder has to stay, whatever became of its branch. `into`: where it landed. */
export async function folderReason(
  core: EngineCore,
  c: Checkout,
  into?: string,
): Promise<string | null> {
  const lease = leaseState(await loadLeaseRow(core.store, c.identity));
  if (lease.shared.runSessions + lease.shared.terminals > 0) {
    return "A Run session or terminal is open in it.";
  }
  // The caller holds the checkout's lease, so no turn or sub-agent works here now; one may wait.
  const queued = await core.store.get(
    `SELECT 1 FROM threads t JOIN checkouts c ON c.id = t.checkout_id
      WHERE c.identity = ? AND EXISTS (SELECT 1 FROM queue_entries q WHERE q.thread_id = t.id
        AND q.state IN ('pending', 'held', 'dispatching')) LIMIT 1`,
    [c.identity],
  );
  if (queued) return "A message is waiting to run in it.";
  if (!existsSync(c.path)) {
    // Deleted by hand: there's nothing left to lose, and cleaning up records that it's gone. With
    // the folder around it gone too, it may be on a drive that isn't connected now.
    const around = dirname(c.path);
    return existsSync(around) ? null : `Mythra can't look in it: ${around} isn't there.`;
  }
  const git = core.ports.land.git;
  const dirty = await readStatus(git, c.path);
  if (dirty.length > 0) {
    const names = dirty.slice(0, 3).map((e) => e.path);
    return `It has uncommitted changes (${names.join(", ")}${dirty.length > 3 ? ", …" : ""}).`;
  }
  const hidden = await hiddenWork(git, c.path);
  if (hidden?.kind === "submodules")
    return "It has submodules, and their commits would go with it.";
  if (hidden?.kind === "worktree") return `Another worktree is inside it (${hidden.path}).`;
  if (!hidden || (into && (await mergedInto(git, c.path, { tip: "HEAD", target: into })))) {
    return null;
  }
  const { count } = hidden;
  return `It has ${plural(count, "commit")} that ${count === 1 ? "isn't" : "aren't"} on any branch.`;
}

/**
 * Removes the worktree and its branch when `keepReason` finds nothing, and takes the inventory. The
 * caller holds the checkout's Git-op lease, so no turn or check starts meanwhile. Once the work landed,
 * a removal that fails (a program still uses the folder) is one more reason it was kept, not an error.
 */
export async function cleanUp(core: EngineCore, x: Landable, t: CleanupTarget): Promise<Cleanup> {
  const c = x.checkout;
  let gone: RemovedWorktree | null = null;
  let why: string | null;
  try {
    why = await keepReason(core, x, t);
    if (!why) gone = await remove(core, x, t);
  } catch (err) {
    if (!t.into) throw err;
    core.log(`cleaning up ${c.path} after it landed failed`, err);
    why = whyStopped(err);
  }
  const removed: LandInventoryEntry[] = [];
  const kept: LandInventoryEntry[] = [];
  if (!gone) {
    kept.push({ kind: "worktree", label: "Worktree folder", detail: `${c.path}. ${why ?? ""}` });
    kept.push({ kind: "branch", label: `Branch ${x.branch}`, detail: "Kept with its worktree." });
  } else {
    removed.push({
      kind: "worktree",
      label: "Worktree folder",
      detail: c.path,
      bytes: gone.freedBytes,
    });
    if (gone.branch.deleted) {
      removed.push({
        kind: "branch",
        label: `Branch ${x.branch}`,
        detail: t.into
          ? `Its work is on ${t.into.name}.`
          : "It had no commits that aren't on another branch.",
      });
    } else if (gone.branch.keptReason) {
      kept.push({ kind: "branch", label: `Branch ${x.branch}`, detail: gone.branch.keptReason });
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
  return { cleaned: gone !== null, inventory: { removed, kept } };
}

type RemovedWorktree = Awaited<ReturnType<EngineCore["ports"]["git"]["removeWorktree"]>>;

async function remove(core: EngineCore, x: Landable, t: CleanupTarget): Promise<RemovedWorktree> {
  const c = x.checkout;
  // No turn runs here, but an idle provider process may still sit in the folder.
  // quirk: PLATFORM-028
  const threads = await core.store.all<{ id: ThreadId }>(
    `SELECT t.id FROM threads t JOIN checkouts c ON c.id = t.checkout_id WHERE c.identity = ?`,
    [c.identity],
  );
  await Promise.all(threads.map((th) => core.actor(th.id).runner.closeIdle()));
  return core.ports.git
    .removeWorktree({
      repo: x.repo,
      path: c.path,
      discardUncommitted: false,
      ...(t.into ? { mergedInto: t.into.ref } : {}),
    })
    .catch((err: unknown) => {
      // Already gone (removed by hand): nothing to free.
      if (!isGitError(err, "not-found")) throw err;
      return { freedBytes: 0, branch: { name: x.branch, deleted: false, keptReason: "" } };
    });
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
