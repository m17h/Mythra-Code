// The branches a new thread can start from, and the one a repository starts with.
import { knownBranchTip, knownLocation } from "./known-repo.ts";
import { normalizePath } from "./paths.ts";
import { locateHead } from "./repo.ts";
import type { Git } from "./run.ts";
import { BRANCH_PREFIX } from "./worktrees.ts";

export interface Branches {
  /** The branch checked out here, or null when HEAD is detached. */
  current: string | null;
  /** What a clone of this repository would open: the remote's default, else `main` or `master`. */
  fallback: string | null;
  /** The user's local branches, the latest commit first; Mythra's own (`mythra/…`) aren't listed. */
  branches: string[];
}

const HEADS = "refs/heads/";
const REMOTE_HEAD = "refs/remotes/origin/HEAD";
const MAX_BRANCHES = 200;

export const shortBranch = (ref: string | null): string | null =>
  ref?.startsWith(HEADS) ? ref.slice(HEADS.length) : null;

export async function readBranches(git: Git, cwd: string): Promise<Branches> {
  const current = shortBranch((await locateHead(git, cwd)).branch);
  // No name of a ref can hold a space.
  const out = await git.text(
    [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname) %(symref)",
      HEADS.slice(0, -1),
      REMOTE_HEAD,
    ],
    { cwd },
  );
  let remote: string | null = null;
  const all: string[] = [];
  for (const line of out.split("\n")) {
    const [ref = "", points = ""] = line.split(" ");
    if (ref === REMOTE_HEAD) remote = points.replace(/^refs\/remotes\/origin\//, "") || null;
    const name = shortBranch(ref);
    if (name && (name === current || !name.startsWith(BRANCH_PREFIX))) all.push(name);
  }
  const fallback = [remote, "main", "master"].find((b) => b && all.includes(b)) ?? null;
  const branches = all.slice(0, MAX_BRANCHES);
  for (const b of [fallback, current])
    if (b && all.includes(b) && !branches.includes(b)) branches.push(b);
  return { current, fallback, branches };
}

/** A local branch's commit; null when there's no branch of that name (a tag or a commit id isn't one). */
export async function branchTip(git: Git, cwd: string, branch: string): Promise<string | null> {
  const ref = `${HEADS}${branch}`;
  const loc = await knownLocation(normalizePath(cwd));
  const known = loc && (await knownBranchTip(loc, ref));
  if (known) return known;
  // Exactly this ref: `rev-parse` would read `main~1` as a commit.
  const r = await git.run(["show-ref", "--verify", "--hash", ref], { cwd, okCodes: [0, 1, 128] });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}
