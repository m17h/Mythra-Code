// Remotes: which remote and branch a local branch tracks, where that remote is, the remote branch's tip,
// how far apart the two are, and the push. What talks to the remote goes through `runNetwork`; nothing
// here changes the user's Git config.
import { randomBytes } from "node:crypto";
import { GitError, isGitError } from "./errors.ts";
import { isAncestor } from "./land.ts";
import { pushLfs } from "./lfs.ts";
import { NETWORK_TIMEOUT_MS, runNetwork } from "./network.ts";
import { splitNul } from "./parse.ts";
import { resolveCommit } from "./repo.ts";
import { failed, type Git } from "./run.ts";

export interface RemoteBranch {
  remote: string;
  /** The branch's name on the remote, without `refs/heads/`. */
  branch: string;
}

async function config(git: Git, cwd: string, key: string): Promise<string | null> {
  const r = await git.run(["config", "--get", key], { cwd, okCodes: [0, 1] });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

// quirk: GIT-014
// The configured URL identifies the remote; `remote get-url` would apply `insteadOf` rewrites.
export function remoteUrl(git: Git, cwd: string, remote: string): Promise<string | null> {
  return config(git, cwd, `remote.${remote}.url`);
}

/**
 * The remote branch `branch` (a short name) tracks, else the same name on `origin`, or on the only
 * remote there is. Null when the repository has no remote to use.
 */
export async function upstreamOf(
  git: Git,
  cwd: string,
  branch: string,
): Promise<RemoteBranch | null> {
  const r = await git.run(["config", "-z", "--get-regexp", "^(branch|remote)\\."], {
    cwd,
    okCodes: [0, 1],
  });
  // `<key>\n<value>` for each time it's set; the last one counts.
  const set = new Map(
    splitNul(r.stdout).map((entry) => {
      const [key = "", ...value] = entry.toString("utf8").split("\n");
      return [key, value.join("\n").trim()] as const;
    }),
  );
  const remote = set.get(`branch.${branch}.remote`);
  const merge = set.get(`branch.${branch}.merge`);
  if (remote && remote !== "." && merge?.startsWith("refs/heads/")) {
    return { remote, branch: merge.slice("refs/heads/".length) };
  }
  const remotes = [...set.keys()].flatMap((key) => /^remote\.(.+)\.url$/s.exec(key)?.[1] ?? []);
  const pick = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
  return pick ? { remote: pick, branch } : null;
}

/**
 * Where `fetchBranch` puts what it fetched, for a moment: `<time, base 36>-<random>`. One that an engine
 * left when it was ended goes with old snapshots (`staleFetchRef`).
 */
export const FETCH_REF_PREFIX = "refs/mythra/fetch/";
const FETCH_REF_STALE_MS = 60 * 60_000;

/** Whether no fetch can need this ref any more. Names without a time are from before they had one. */
export function staleFetchRef(ref: string, now: number): boolean {
  if (!ref.startsWith(FETCH_REF_PREFIX)) return false;
  const at = /^([0-9a-z]+)-/.exec(ref.slice(FETCH_REF_PREFIX.length))?.[1];
  return at === undefined || now - Number.parseInt(at, 36) > FETCH_REF_STALE_MS;
}

// quirk: GIT-016
/**
 * The remote branch's tip, fetched into a uniquely named private ref that is removed again (by
 * name and value); the caller merges exactly this object. Null when the branch isn't there.
 */
export async function fetchBranch(
  git: Git,
  cwd: string,
  o: RemoteBranch & { timeoutMs?: number },
): Promise<string | null> {
  const temp = `${FETCH_REF_PREFIX}${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const from = `+refs/heads/${o.branch}:${temp}`;
  // quirk: GIT-051
  // A submodule has a config of its own, and `submodule.<name>.fetchRecurseSubmodules` beats `-c`.
  const quiet = ["--no-tags", "--no-write-fetch-head", "--no-recurse-submodules"];
  const args = ["fetch", ...quiet, o.remote, from];
  const timeoutMs = o.timeoutMs ?? NETWORK_TIMEOUT_MS;
  const r = await runNetwork(git, args, { cwd, remote: o.remote, timeoutMs, okCodes: [0, 128] });
  if (r.code !== 0) {
    if (/couldn't find remote ref/i.test(r.stderr)) return null;
    throw failed(args, r.code, r.stderr);
  }
  const tip = await resolveCommit(git, cwd, temp);
  await git.run(["update-ref", "-d", temp, tip], { cwd, okCodes: [0, 1, 128] });
  return tip;
}

/** The branch's tip on the remote right now (`ls-remote`), or null when it doesn't exist. */
export async function remoteBranchTip(
  git: Git,
  cwd: string,
  o: RemoteBranch & { timeoutMs?: number },
): Promise<string | null> {
  const ref = `refs/heads/${o.branch}`;
  const { stdout } = await runNetwork(git, ["ls-remote", "--heads", o.remote, ref], {
    cwd,
    remote: o.remote,
    timeoutMs: o.timeoutMs ?? NETWORK_TIMEOUT_MS,
  });
  for (const line of stdout.toString("utf8").split("\n")) {
    const [oid, name] = line.split("\t");
    if (name === ref && oid) return oid;
  }
  return null;
}

/** How a local branch and the remote branch it goes to differ. */
export interface RemoteDistance {
  /** The remote branch's tip; null when it isn't there yet. */
  tip: string | null;
  ahead: number;
  behind: number;
}

/** Asks the remote where its branch is now, and counts from `commit`. */
export async function remoteDistance(
  git: Git,
  cwd: string,
  o: RemoteBranch & { commit: string },
): Promise<RemoteDistance> {
  const tip = await fetchBranch(git, cwd, o);
  const count = async (...range: string[]) =>
    Number(await git.text(["rev-list", "--count", ...range], { cwd }));
  if (!tip) {
    const ahead = await count(o.commit, "--not", `--remotes=${o.remote}`);
    return { tip, ahead, behind: 0 };
  }
  const [ahead, behind] = await Promise.all([
    count(o.commit, `^${tip}`),
    count(tip, `^${o.commit}`),
  ]);
  return { tip, ahead, behind };
}

export type PushResult = "pushed" | "rejected" | "unknown";

// quirk: GIT-015
/**
 * Pushes `commit` to the remote branch with an exact lease: the branch must still be at `expected`
 * (or absent, for null), so nothing someone else pushed is ever overwritten, and `commit` must
 * follow `expected`. `rejected`: the remote moved, nothing changed. A push that timed out may have
 * landed: the remote is asked, and `unknown` means it couldn't say. Never retried here. Git LFS's files
 * go first: no hook runs, and one of the hooks is what uploads them (GIT-041).
 */
export async function pushBranch(
  git: Git,
  cwd: string,
  o: RemoteBranch & { commit: string; expected: string | null; timeoutMs?: number },
): Promise<PushResult> {
  if (o.expected && !(await isAncestor(git, cwd, o.expected, o.commit))) {
    throw new GitError("invalid", `The remote ${o.branch} has commits this branch doesn't`);
  }
  const ref = `refs/heads/${o.branch}`;
  const args = [
    "push",
    "--porcelain",
    "--no-verify",
    `--force-with-lease=${ref}:${o.expected ?? ""}`,
    o.remote,
    `${o.commit}:${ref}`,
  ];
  await pushLfs(git, cwd, o);
  try {
    const r = await runNetwork(git, args, {
      cwd,
      remote: o.remote,
      push: true,
      timeoutMs: o.timeoutMs ?? NETWORK_TIMEOUT_MS,
      okCodes: [0, 1],
    });
    if (r.code === 0) return "pushed";
    if (/\[rejected\]|stale info|non-fast-forward/i.test(r.stdout.toString("utf8") + r.stderr)) {
      return "rejected";
    }
    throw new GitError("git-failed", `git push: ${firstLine(r.stderr)}`, {
      args,
      exitCode: r.code,
      stderr: r.stderr,
    });
  } catch (err) {
    if (!isGitError(err, "timeout")) throw err;
    const tip = await remoteBranchTip(git, cwd, o).catch(() => undefined);
    return tip === o.commit ? "pushed" : "unknown";
  }
}

function firstLine(s: string): string {
  return s.split(/\r?\n/).find((l) => l.trim() !== "") ?? "failed";
}
