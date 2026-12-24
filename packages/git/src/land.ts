// Land (product.md §2.10): what landing a branch on a target would do, worked out without touching
// any working tree, index or ref, and the moves that land it: a commit of an exact tree, a
// fast-forward of a checked-out branch, a compare-and-set of a ref. Nothing here pushes (remote.ts)
// and nothing runs a hook. Every move re-reads what it moved rather than trusting exit codes.
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { betweenCommits } from "./between-commits.ts";
import { GitError } from "./errors.ts";
import { putHalfMovedBack, refusedToMove } from "./half-moved.ts";
import { lockDeadline, onceIndexIsFree } from "./index-lock.ts";
import { identityEnv } from "./keep.ts";
import { knownLocation, knownTree, rememberTree } from "./known-repo.ts";
import { splitNul } from "./parse.ts";
import { normalizePath } from "./paths.ts";
import { locateHead, locateRepo, readHead, resolveCommit } from "./repo.ts";
import { CHECKOUT_TIMEOUT_MS, type Env, type Git } from "./run.ts";

/** `upToDate`: the target has it all; `fastForward`: only the source moved; `merge`: both did. */
type LandKind = "upToDate" | "fastForward" | "merge";

export interface LandPlan {
  /** The target's commit the plan was worked out against. */
  target: string;
  /** The source's commit. */
  source: string;
  kind: LandKind;
  /** The tree the target ends up with; null when the two conflict. */
  tree: string | null;
  /** Paths both sides change in ways Git can't merge. Empty when none. */
  conflicts: string[];
  /** Commits only the target has, and commits only the source has. */
  behind: number;
  ahead: number;
}

/** True when `a` is `b` or one of its ancestors. */
export async function isAncestor(git: Git, cwd: string, a: string, b: string): Promise<boolean> {
  return betweenCommits(cwd, "isAncestor", [a, b], async () => {
    const r = await git.run(["merge-base", "--is-ancestor", a, b], { cwd, okCodes: [0, 1] });
    return r.code === 0;
  });
}

export async function treeOf(git: Git, cwd: string, commit: string): Promise<string> {
  const loc = await knownLocation(normalizePath(cwd));
  const known = loc && knownTree(loc, commit);
  if (known) return known;
  return git.text(["rev-parse", "--verify", `${commit}^{tree}`], { cwd });
}

/**
 * The tree merging `source` into `target` would give, or the conflicting paths, computed in memory:
 * no file, index entry or ref changes, so a conflict leaves both branches exactly as they were.
 */
export async function mergeTrees(
  git: Git,
  cwd: string,
  target: string,
  source: string,
): Promise<{ tree: string; conflicts: string[] }> {
  const r = await git.run(
    ["merge-tree", "--write-tree", "--name-only", "-z", "--messages", target, source],
    { cwd, okCodes: [0, 1] },
  );
  const [tree, ...rest] = splitNul(r.stdout).map((b) => b.toString("utf8"));
  if (!tree) throw new GitError("git-failed", "git merge-tree printed no tree");
  if (r.code === 0) return { tree, conflicts: [] };
  // The files with conflicts, an empty field, then the messages.
  const end = rest.indexOf("");
  const files = end < 0 ? rest : rest.slice(0, end);
  // quirk: GIT-057
  const conflicts = files.length > 0 || end < 0 ? files : conflictingFolders(rest.slice(end + 1));
  if (conflicts.length === 0) {
    throw new GitError("git-failed", "git merge-tree found a conflict and didn't say where");
  }
  return { tree, conflicts: [...new Set(conflicts)] };
}

/** The paths of `merge-tree -z`'s conflict messages, each `<how many paths>`, those, a type and a text. */
function conflictingFolders(fields: readonly string[]): string[] {
  const found: string[] = [];
  for (let at = 0; at < fields.length; ) {
    const type = at + 1 + Number(fields[at]);
    if (!(type < fields.length)) break;
    if (fields[type]?.startsWith("CONFLICT")) found.push(...fields.slice(at + 1, type));
    at = type + 2;
  }
  return found;
}

/** Both sides' commits, each with its tree. */
async function commitsAndTrees(
  git: Git,
  cwd: string,
  o: { target: string; source: string },
): Promise<[string, string, string, string]> {
  const sides = [o.target, o.source];
  const optionLike = sides.find((s) => s === "" || s.startsWith("-"));
  if (optionLike !== undefined) throw new GitError("invalid", `Not a revision: ${optionLike}`);
  const loc = await knownLocation(normalizePath(cwd));
  const trees = sides.map((s) => loc && knownTree(loc, s));
  if (trees[0] && trees[1]) return [o.target, trees[0], o.source, trees[1]];
  const r = await git.run(
    ["rev-parse", ...sides.flatMap((s) => [`${s}^{commit}`, `${s}^{tree}`])],
    { cwd, okCodes: [0, 128] },
  );
  const [target, targetTree, source, sourceTree] = r.stdout.toString("utf8").trim().split("\n");
  if (r.code === 0 && target && targetTree && source && sourceTree) {
    return [target, targetTree, source, sourceTree];
  }
  // One of them isn't there; this says which.
  for (const side of sides) await resolveCommit(git, cwd, side);
  throw new GitError("not-found", `No such commits: ${sides.join(", ")}`);
}

/** What landing `source` on `target` would do, from their commits alone. */
export async function planLand(
  git: Git,
  cwd: string,
  o: { target: string; source: string },
): Promise<LandPlan> {
  const [target, targetTree, source, sourceTree] = await commitsAndTrees(git, cwd, o);
  const count = ["rev-list", "--left-right", "--count", `${target}...${source}`];
  const out = await betweenCommits(cwd, "apart", [target, source], () => git.text(count, { cwd }));
  const [behind = 0, ahead = 0] = out.trim().split(/\s+/).map(Number);
  const plan = { target, source, behind, ahead, conflicts: [] as string[] };
  if (ahead === 0) return { ...plan, kind: "upToDate", tree: targetTree };
  if (behind === 0) return { ...plan, kind: "fastForward", tree: sourceTree };
  // quirk: GIT-017
  // Computed with `merge-tree` before anything moves; a conflict stops Land with nothing changed.
  const m = await mergeTrees(git, cwd, target, source);
  if (m.conflicts.length > 0) return { ...plan, kind: "merge", tree: null, conflicts: m.conflicts };
  return { ...plan, kind: "merge", tree: m.tree };
}

/**
 * A commit of exactly `tree` on `parents`. No hook runs; the identity is the user's (GIT-018), or
 * `identity` when the caller has asked for it already (`identityEnv`).
 */
export async function commitTree(
  git: Git,
  cwd: string,
  o: { tree: string; parents: readonly string[]; message: string; identity?: Env },
): Promise<string> {
  const input = o.message.endsWith("\n") ? o.message : `${o.message}\n`;
  const args = ["commit-tree", o.tree, ...o.parents.flatMap((p) => ["-p", p]), "-F", "-"];
  const env = o.identity ?? (await identityEnv(git, cwd));
  const commit = await git.text(args, { cwd, input, env });
  const loc = await knownLocation(normalizePath(cwd));
  if (loc) rememberTree(loc, commit, o.tree);
  return commit;
}

/**
 * Moves `ref` (a full ref, `refs/heads/main`) from `from` to `to` when no folder has it checked out.
 * Compare-and-set: a ref that moved since `from` was read is left alone (`head-moved`).
 */
export async function moveRef(
  git: Git,
  cwd: string,
  o: { ref: string; from: string; to: string; message: string },
): Promise<void> {
  if (!o.ref.startsWith("refs/")) throw new GitError("invalid", `Not a full ref: ${o.ref}`);
  const r = await git.run(["update-ref", "-m", o.message, o.ref, o.to, o.from], {
    cwd,
    okCodes: [0, 1, 128],
  });
  // quirk: GIT-005
  // Read the ref again rather than trusting the exit code.
  const now = await resolveCommit(git, cwd, o.ref).catch(() => null);
  if (r.code !== 0 || now !== o.to) {
    throw new GitError("head-moved", `${o.ref} moved since it was read`, { stderr: r.stderr });
  }
}

/**
 * In a folder's own Git dir while Land moves the folder (`refs/worktree/` is private to a worktree):
 * the commit its files move to. Gone, in the same step, once its branch has moved too.
 */
const MOVE_REF = "refs/worktree/mythra/move";
/** How long `undoCutMove` waits for a Git command that outlived the engine. */
const GIT_BUSY_MS = 10_000;

/**
 * Fast-forwards the branch checked out in `cwd` from `from` to `to`: its index and files follow the
 * way `git merge --ff-only` moves them, and local changes to other files stay. A local change (or
 * an untracked or ignored file) where the move writes refuses it with nothing changed (`dirty`).
 * The branch then moves by compare-and-set; if it moved meanwhile, the files go to where it is.
 */
export async function fastForwardCheckout(
  git: Git,
  o: { cwd: string; from: string; to: string; message: string; indexBusyMs?: number | undefined },
): Promise<void> {
  const { head, branch } = await locateHead(git, o.cwd);
  if (head !== o.from) {
    throw new GitError("head-moved", `HEAD is ${head ?? "unborn"}, not ${o.from}`);
  }
  if (!branch) throw new GitError("invalid", "HEAD isn't on a branch");
  if (!(await isAncestor(git, o.cwd, o.from, o.to))) {
    throw new GitError("invalid", `${o.to} doesn't follow ${o.from}`);
  }
  // quirk: GIT-032
  // The files move first and the branch last, so the folder says so until both have.
  await git.run(["update-ref", MOVE_REF, o.to], { cwd: o.cwd });
  try {
    await moveFiles(git, o.cwd, o.from, o.to, o.indexBusyMs);
  } catch (err) {
    await forgetMove(git, o.cwd);
    throw err;
  }
  const set = await git.run(["update-ref", "-m", o.message, "--stdin"], {
    cwd: o.cwd,
    input: `update HEAD ${o.to} ${o.from}\ndelete ${MOVE_REF} ${o.to}\n`,
    okCodes: [0, 1, 128],
  });
  if (set.code !== 0) {
    // The branch moved between the check and here: the files go to where it is now.
    await undoCutMove(git, o.cwd).catch(() => false);
    throw new GitError("head-moved", `${branch} moved while it was being updated`, {
      stderr: set.stderr,
    });
  }
  // quirk: GIT-005
  const after = await readHead(git, o.cwd);
  if (after !== o.to) throw new GitError("head-moved", `HEAD is ${after ?? "unborn"}, not ${o.to}`);
}

/**
 * Puts right a folder whose move was cut short between its files and its branch (the engine died):
 * the files the move had changed go to what HEAD has, and nothing else is touched. False when no
 * move was cut short. Refused with nothing changed (`dirty`) when those files were edited since.
 * It's tried once: the folder's mark goes either way.
 */
export async function undoCutMove(git: Git, cwd: string): Promise<boolean> {
  const to = await resolveCommit(git, cwd, MOVE_REF).catch(() => null);
  if (!to) return false;
  // quirk: PLATFORM-038
  // The Git command that was moving the files may still run; its index lock goes when it ends.
  await waitForIndex(git, cwd);
  try {
    await moveFiles(git, cwd, to, "HEAD");
  } finally {
    await forgetMove(git, cwd);
  }
  return true;
}

/**
 * Waits until no Git command has the checkout's index, for as long as one that outlived the engine may
 * take. The lock when it's still there after that.
 */
export async function waitForIndex(
  git: Git,
  cwd: string,
  busyMs = GIT_BUSY_MS,
): Promise<string | null> {
  const lock = `${(await locateRepo(git, cwd)).indexFile}.lock`;
  // A checkout holds it from start to end, so a lock older than `busyMs` can still be in use; one older
  // than any checkout of ours isn't.
  const until = Math.min(Date.now() + busyMs, lockDeadline(lock, CHECKOUT_TIMEOUT_MS));
  for (; existsSync(lock); await sleep(50)) {
    if (Date.now() >= until) return lock;
  }
  return null;
}

/**
 * The index and the files go from commit `from` to `to`, or nothing changes: `dirty`, `index-locked`, or
 * `git-failed` when Git couldn't write a file. `restore-partial`: what it had written didn't go back.
 */
export async function moveFiles(
  git: Git,
  cwd: string,
  from: string,
  to: string,
  busyMs?: number,
): Promise<void> {
  const okCodes = [0, 1, 128];
  // quirk: GIT-017
  // Two-tree `read-tree -m -u` refuses to overwrite untracked and ignored files, unlike `ort`.
  // Paths that are already as `to` has them stay, so moving back a move that never began is a no-op.
  const args = ["read-tree", "-m", "-u", from, to];
  let since = 0;
  const move = await onceIndexIsFree(async () => {
    for (let tries = 1; ; tries++) {
      // Fresh stat data, so files only touched (not changed) don't count as local changes.
      const fresh = await git.run(["update-index", "-q", "--refresh"], { cwd, okCodes });
      since = Date.now();
      const moved = await git.run(args, { cwd, okCodes, timeoutMs: CHECKOUT_TIMEOUT_MS });
      // Another command had the index for the refresh and was done before the move: a touched file is
      // then no reason to refuse.
      const stale = moved.code !== 0 && fresh.code === 128 && refusedToMove(moved.stderr);
      if (!stale || tries === 3) return moved;
    }
  }, busyMs);
  if (move.code === 0) return;
  const why = move.stderr.split(/\r?\n/).find((l) => l.trim() !== "") ?? "local changes";
  if (refusedToMove(move.stderr)) {
    throw new GitError("dirty", `Local changes are in the way: ${why}`, { stderr: move.stderr });
  }
  const said = `Git couldn't update the files (${why})`;
  try {
    await putHalfMovedBack(git, cwd, { from, to, since });
  } catch (cause) {
    throw new GitError("restore-partial", `${said}, and some didn't go back to how they were`, {
      stderr: move.stderr,
      cause,
    });
  }
  throw new GitError("git-failed", `${said}. They are as they were`, { stderr: move.stderr });
}

async function forgetMove(git: Git, cwd: string): Promise<void> {
  await git.run(["update-ref", "-d", MOVE_REF], { cwd, okCodes: [0, 1, 128] });
}
