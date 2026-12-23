import { FETCH_REF_PREFIX, staleFetchRef } from "./remote.ts";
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

export interface PruneOptions {
  /**
   * Only refs whose scope starts with this are considered (`<owner>.` for
   * `refs/mythra/snapshots/<owner>.<kind>/<id>`): another engine's refs in the same repository are
   * never touched, nor are refs from before scopes named an owner, but for those in `unowned`.
   */
  scopePrefix: string;
  /** Trees still referenced: a ref whose commit holds one of them is never deleted. */
  keepTrees: ReadonlySet<string>;
  /** A ref younger than this is never deleted: its snapshot row may not be committed yet. */
  minAgeMs: number;
  /** At most this many deletions per call (oldest first). */
  max: number;
  /**
   * Scopes from before refs named an owner that no owner needs beyond this age, whichever made them:
   * a ref in one goes then, unless it's the only one here that holds a tree in `keepTrees`.
   */
  unowned?: { scopes: readonly string[]; minAgeMs: number };
  now?: number;
}

/**
 * Deletes this owner's snapshot refs whose tree nothing references any more, in one transaction,
 * each bound to the commit it was seen at, and with them what a fetch that was cut short left
 * (GIT-016). Objects go with the user's next `git gc`.
 */
export async function pruneSnapshotRefs(git: Git, at: string, o: PruneOptions): Promise<GcResult> {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_-]*\.$/.test(o.scopePrefix)) {
    throw new Error(`pruneSnapshotRefs needs an owner prefix ending in ".": ${o.scopePrefix}`);
  }
  const loc = await locateRepo(git, at);
  const out = await git.text(
    [
      "for-each-ref",
      "--sort=committerdate",
      "--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(tree)",
      SNAPSHOT_REF_PREFIX,
      FETCH_REF_PREFIX,
    ],
    { cwd: loc.root },
  );
  const prefix = `${SNAPSHOT_REF_PREFIX}${o.scopePrefix}`;
  const unownedPrefixes = (o.unowned?.scopes ?? []).map((s) => `${snapshotRef(s)}/`);
  const now = o.now ?? Date.now();
  const doomed: { ref: string; commit: string }[] = [];
  const unowned: { ref: string; commit: string; tree: string; age: number }[] = [];
  /** Needed trees that a ref which stays holds. */
  const held = new Set<string>();
  let kept = 0;
  for (const line of out.split("\n")) {
    const [ref, commit, time, tree] = line.split("\0");
    if (!ref || !commit || !time || !tree) continue;
    if (staleFetchRef(ref, now)) {
      doomed.push({ ref, commit });
      continue;
    }
    const age = now - Number(time) * 1000;
    if (unownedPrefixes.some((p) => ref.startsWith(p))) unowned.push({ ref, commit, tree, age });
    if (!ref.startsWith(prefix)) continue;
    const needed = o.keepTrees.has(tree);
    if (needed) held.add(tree);
    if (age < o.minAgeMs || needed || doomed.length >= o.max) kept++;
    else doomed.push({ ref, commit });
  }
  for (const { ref, commit, tree, age } of unowned) {
    const needed = o.keepTrees.has(tree) && !held.has(tree);
    if (needed) held.add(tree);
    const young = age < (o.unowned?.minAgeMs ?? 0);
    if (young || needed || doomed.length >= o.max) kept++;
    else doomed.push({ ref, commit });
  }
  if (doomed.length > 0) {
    const input = doomed.map((r) => `delete ${r.ref}\0${r.commit}\0`).join("");
    await git.run(["update-ref", "-m", "mythra snapshot gc", "--stdin", "-z"], {
      cwd: loc.root,
      input,
    });
  }
  return { deleted: doomed.map((r) => r.ref), kept };
}
