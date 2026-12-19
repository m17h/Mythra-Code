import { locateRepo } from "./repo.ts";
import type { Git } from "./run.ts";
import { SNAPSHOT_REF_PREFIX, snapshotRef } from "./snapshots.ts";

export interface SnapshotRefInfo {
  ref: string;
  commit: string;
  /** Committer time of the snapshot commit, in ms. */
  createdAt: number;
}

export interface SnapshotBudget {
  /** Snapshots older than this are deleted. */
  maxAgeMs: number;
  /** At most this many of the newest unpinned snapshots are kept (per call's scope). */
  maxCount: number;
  /** Full refs the engine still needs (task anchors, open turns): never deleted, never counted. */
  keep?: Iterable<string>;
  /** Only this scope's refs; default: every Mythra snapshot ref. */
  scope?: string;
  now?: number;
}

export interface GcResult {
  deleted: string[];
  kept: number;
}

/** Snapshot refs, newest first. */
export async function listSnapshotRefs(
  git: Git,
  at: string,
  scope?: string,
): Promise<SnapshotRefInfo[]> {
  const loc = await locateRepo(git, at);
  const prefix = scope === undefined ? SNAPSHOT_REF_PREFIX : `${snapshotRef(scope)}/`;
  const out = await git.text(
    ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(committerdate:unix)", prefix],
    { cwd: loc.root },
  );
  const refs: SnapshotRefInfo[] = [];
  for (const line of out.split("\n")) {
    const [ref, commit, time] = line.split("\0");
    if (ref && commit && time) refs.push({ ref, commit, createdAt: Number(time) * 1000 });
  }
  return refs.sort((a, b) => b.createdAt - a.createdAt || (a.ref < b.ref ? 1 : -1));
}

/** Which refs a budget deletes. Pure, so the policy is testable without Git. */
export function selectForDeletion(
  refs: readonly SnapshotRefInfo[],
  budget: SnapshotBudget,
): SnapshotRefInfo[] {
  const keep = new Set(budget.keep ?? []);
  const now = budget.now ?? Date.now();
  const newestFirst = [...refs].sort((a, b) => b.createdAt - a.createdAt);
  let counted = 0;
  return newestFirst.filter((r) => {
    if (keep.has(r.ref)) return false;
    counted++;
    return counted > budget.maxCount || now - r.createdAt > budget.maxAgeMs;
  });
}

/**
 * Delete snapshot refs past the age or count budget, in one transaction, each bound to the commit
 * it was seen at. Objects go with the user's next `git gc`; this never runs gc itself.
 */
export async function gcSnapshots(git: Git, at: string, budget: SnapshotBudget): Promise<GcResult> {
  const loc = await locateRepo(git, at);
  const refs = await listSnapshotRefs(git, loc.root, budget.scope);
  const doomed = selectForDeletion(refs, budget);
  if (doomed.length > 0) {
    const input = doomed.map((r) => `delete ${r.ref}\0${r.commit}\0`).join("");
    await git.run(["update-ref", "-m", "mythra snapshot gc", "--stdin", "-z"], {
      cwd: loc.root,
      input,
    });
  }
  return { deleted: doomed.map((r) => r.ref), kept: refs.length - doomed.length };
}
