// Land (product.md §2.10): what landing a branch on a target would do, worked out without touching
// any working tree, index or ref, and the moves that land it: a commit of an exact tree, a
// fast-forward of a checked-out branch, a compare-and-set of a ref. Nothing here pushes (remote.ts)
// and nothing runs a hook. Every move re-reads what it moved rather than trusting exit codes.
import { GitError } from "./errors.ts";
import { identityEnv } from "./keep.ts";
import { splitNul } from "./parse.ts";
import { readBranch, readHead, resolveCommit } from "./repo.ts";
import type { Git } from "./run.ts";

/** `upToDate`: the target has it all; `fastForward`: only the source moved; `merge`: both did. */
export type LandKind = "upToDate" | "fastForward" | "merge";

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
  const r = await git.run(["merge-base", "--is-ancestor", a, b], { cwd, okCodes: [0, 1] });
  return r.code === 0;
}

export async function treeOf(git: Git, cwd: string, commit: string): Promise<string> {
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
    ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", target, source],
    { cwd, okCodes: [0, 1] },
  );
  const [tree, ...paths] = splitNul(r.stdout).map((b) => b.toString("utf8"));
  if (!tree) throw new GitError("git-failed", "git merge-tree printed no tree");
  return { tree, conflicts: r.code === 0 ? [] : [...new Set(paths.filter((p) => p !== ""))] };
}

/** What landing `source` on `target` would do, from their commits alone. */
export async function planLand(
  git: Git,
  cwd: string,
  o: { target: string; source: string },
): Promise<LandPlan> {
  const [target, source] = await Promise.all([
    resolveCommit(git, cwd, o.target),
    resolveCommit(git, cwd, o.source),
  ]);
  const out = await git.text(["rev-list", "--left-right", "--count", `${target}...${source}`], {
    cwd,
  });
  const [behind = 0, ahead = 0] = out.trim().split(/\s+/).map(Number);
  const plan = { target, source, behind, ahead, conflicts: [] as string[] };
  if (ahead === 0) return { ...plan, kind: "upToDate", tree: await treeOf(git, cwd, target) };
  if (behind === 0) return { ...plan, kind: "fastForward", tree: await treeOf(git, cwd, source) };
  // quirk: GIT-017
  // Computed with `merge-tree` before anything moves; a conflict stops Land with nothing changed.
  const m = await mergeTrees(git, cwd, target, source);
  if (m.conflicts.length > 0) return { ...plan, kind: "merge", tree: null, conflicts: m.conflicts };
  return { ...plan, kind: "merge", tree: m.tree };
}

/** A commit of exactly `tree` on `parents`. No hook runs; the identity is the user's (GIT-018). */
export async function commitTree(
  git: Git,
  cwd: string,
  o: { tree: string; parents: readonly string[]; message: string },
): Promise<string> {
  await git.run(["cat-file", "-e", `${o.tree}^{tree}`], { cwd });
  const message = o.message.endsWith("\n") ? o.message : `${o.message}\n`;
  return git.text(["commit-tree", o.tree, ...o.parents.flatMap((p) => ["-p", p]), "-F", "-"], {
    cwd,
    input: message,
    env: await identityEnv(git, cwd),
  });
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
 * Fast-forwards the branch checked out in `cwd` from `from` to `to`: its index and files follow the
 * way `git merge --ff-only` moves them, and local changes to other files stay. A local change (or
 * an untracked or ignored file) where the move writes refuses it with nothing changed (`dirty`).
 * The branch then moves by compare-and-set; if it moved meanwhile, the files go back.
 */
export async function fastForwardCheckout(
  git: Git,
  o: { cwd: string; from: string; to: string; message: string },
): Promise<void> {
  const [head, branch] = await Promise.all([readHead(git, o.cwd), readBranch(git, o.cwd)]);
  if (head !== o.from) {
    throw new GitError("head-moved", `HEAD is ${head ?? "unborn"}, not ${o.from}`);
  }
  if (!branch) throw new GitError("invalid", "HEAD isn't on a branch");
  if (!(await isAncestor(git, o.cwd, o.from, o.to))) {
    throw new GitError("invalid", `${o.to} doesn't follow ${o.from}`);
  }
  // Fresh stat data, so files only touched (not changed) don't count as local changes.
  await git.run(["update-index", "-q", "--refresh"], { cwd: o.cwd, okCodes: [0, 1, 128] });
  // quirk: GIT-017
  // Two-tree `read-tree -m -u` refuses to overwrite untracked and ignored files, unlike `ort`.
  const move = await git.run(["read-tree", "-m", "-u", o.from, o.to], {
    cwd: o.cwd,
    okCodes: [0, 1, 128],
  });
  if (move.code !== 0) {
    const why = move.stderr.split(/\r?\n/).find((l) => l.trim() !== "") ?? "local changes";
    throw new GitError("dirty", `Local changes are in the way: ${why}`, { stderr: move.stderr });
  }
  const set = await git.run(["update-ref", "-m", o.message, "HEAD", o.to, o.from], {
    cwd: o.cwd,
    okCodes: [0, 1, 128],
  });
  if (set.code !== 0) {
    // The branch moved between the check and here: put the files back as they were.
    await git.run(["read-tree", "-m", "-u", o.to, o.from], { cwd: o.cwd, okCodes: [0, 1, 128] });
    throw new GitError("head-moved", `${branch} moved while it was being updated`, {
      stderr: set.stderr,
    });
  }
  // quirk: GIT-005
  const after = await readHead(git, o.cwd);
  if (after !== o.to) throw new GitError("head-moved", `HEAD is ${after ?? "unborn"}, not ${o.to}`);
}
