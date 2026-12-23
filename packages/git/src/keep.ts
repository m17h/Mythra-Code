// Keep (product.md §2.9): a reviewed commit of an exact tree on top of the checkout's HEAD. The
// tree is committed as an object (`commit-tree`), so what lands is byte for byte what was reviewed,
// whatever the working tree holds now; no hook runs, so none can change it. The branch moves only
// from the HEAD the caller checked (a compare-and-set). Then only the index entries of the paths the
// commit changed are set as the commit has them, so `git status` shows later edits as uncommitted,
// and whatever else the user had staged stays staged. Nothing is pushed or merged.
import path from "node:path";
import { GitError, isGitError } from "./errors.ts";
import { onceIndexIsFree } from "./index-lock.ts";
import { rememberTree } from "./known-repo.ts";
import { toGitEnvPath } from "./paths.ts";
import { locateHead, resolveCommit } from "./repo.ts";
import type { Env, Git } from "./run.ts";
import { withScratch } from "./scratch.ts";

export interface CommitInfo {
  id: string;
  tree: string;
  parents: string[];
}

/** A commit's id, tree and parents, from the object itself (plumbing: runs no repository program). */
export async function readCommit(git: Git, cwd: string, rev: string): Promise<CommitInfo> {
  const id = await resolveCommit(git, cwd, rev);
  const body = await git.text(["cat-file", "commit", id], { cwd });
  const head = body.slice(0, body.indexOf("\n\n") === -1 ? body.length : body.indexOf("\n\n"));
  let tree = "";
  const parents: string[] = [];
  for (const line of head.split("\n")) {
    if (line.startsWith("tree ")) tree = line.slice(5).trim();
    else if (line.startsWith("parent ")) parents.push(line.slice(7).trim());
  }
  if (!tree) throw new GitError("invalid", `Not a commit: ${rev}`);
  return { id, tree, parents };
}

/**
 * `onto` with every path that differs between `from` and `to` set as `to` has it (added, changed
 * or removed), built in a throwaway index. When `onto` is `from`, that is `to` itself. Keep uses it
 * so a commit holds the reviewed changes on top of HEAD, and nothing that was already uncommitted
 * before the task started.
 */
export async function applyTreeChanges(
  git: Git,
  cwd: string,
  o: { onto: string; from: string; to: string },
): Promise<string> {
  if (o.onto === o.from || o.from === o.to) return o.onto === o.from ? o.to : o.onto;
  return treeWithEntries(git, cwd, o.onto, await changedEntries(git, cwd, o.from, o.to));
}

/** `onto`'s tree with these `update-index --index-info` lines set, built in a throwaway index. */
export function treeWithEntries(
  git: Git,
  cwd: string,
  onto: string,
  entries: readonly string[],
): Promise<string> {
  return withScratch(async (tmp) => {
    const env = { GIT_INDEX_FILE: toGitEnvPath(path.join(tmp, "keep.index")) };
    await git.run(["read-tree", onto], { cwd, env });
    if (entries.length) {
      await git.run(["update-index", "-z", "--index-info"], {
        cwd,
        env,
        input: `${entries.join("\0")}\0`,
      });
    }
    return git.text(["write-tree"], { cwd, env });
  });
}

/**
 * `update-index --index-info` lines that set every path differing between two trees (or commits) as
 * `to` has it: its mode and blob, or mode 0 (removed from the index) when `to` doesn't have it.
 */
async function changedEntries(git: Git, cwd: string, from: string, to: string): Promise<string[]> {
  const raw = await git.run(
    ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--raw", from, to],
    { cwd },
  );
  const fields = raw.stdout.toString("utf8").split("\0");
  const entries: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = (fields[i] as string).split(" ");
    const file = fields[i + 1] as string;
    const mode = meta[1] ?? "";
    const oid = meta[3] ?? "";
    // A removal is mode 0; anything else sets the path to the newer side.
    entries.push(/^0+$/.test(mode) ? `0 ${oid}\t${file}` : `${mode} ${oid}\t${file}`);
  }
  return entries;
}

export interface IndexSync {
  ok: boolean;
  lock?: string;
}

/**
 * After Keep: the checkout's own index gets the kept commit's entries for exactly the paths that
 * commit changed (from its parent), so they no longer show as staged reversals. Every other entry,
 * including what the user staged before or during the task, is left as it was. A refresh then
 * restores stat data, so `git status` needn't re-hash the kept files. `ok` is false when Git refused;
 * `lock` is the `index.lock` another Git command kept for seconds, when that was why. Doing it again changes nothing, so a Keep that was
 * cut short after its commit finishes with it.
 */
export async function syncIndexToKept(
  git: Git,
  cwd: string,
  parent: string,
  commit: string,
): Promise<IndexSync> {
  try {
    const entries = await changedEntries(git, cwd, parent, commit);
    if (entries.length > 0) {
      const input = `${entries.join("\0")}\0`;
      const set = await onceIndexIsFree(() =>
        git.run(["update-index", "-z", "--index-info"], { cwd, input, okCodes: [0, 1, 128] }),
      );
      if (set.code !== 0) return { ok: false };
    }
    // Exit 1 means some files differ from the index (later edits): expected, not a failure.
    const refresh = await git.run(["update-index", "-q", "--refresh"], {
      cwd,
      okCodes: [0, 1, 128],
    });
    return { ok: refresh.code !== 128 };
  } catch (err) {
    const lock = isGitError(err, "index-locked") ? err.lockFile : null;
    return { ok: false, ...(lock === null ? {} : { lock }) };
  }
}

export interface KeepTreeOptions {
  /** The checkout (worktree or project folder). */
  cwd: string;
  /** The tree to commit, exactly. */
  tree: string;
  /** HEAD must still be this commit; it becomes the parent. */
  expectedHead: string;
  message: string;
}

export interface KeptTree {
  commit: string;
  /** The full ref HEAD points at, or null when detached. */
  branch: string | null;
  /** False when the commit landed but updating the index for it failed (GIT-023). */
  indexReset: boolean;
  /** The `index.lock` in the way, when that was why. */
  lock?: string;
}

/** Command-local identity, used only when the user's own isn't complete. Never written to config. */
const FALLBACK = { name: "Mythra Code", email: "mythra-code@localhost" };

// quirk: GIT-018
// A commit needs an identity: the user's when it's complete, else a command-local one.
export async function identityEnv(git: Git, cwd: string): Promise<Env> {
  const r = await git.run(["config", "-z", "--get-regexp", "^user\\.(name|email)$"], {
    cwd,
    okCodes: [0, 1],
  });
  // `<key>\n<value>` for each time it's set; the last one counts.
  const set = new Map<string, string>();
  for (const entry of r.stdout.toString("utf8").split("\0")) {
    const [key = "", ...value] = entry.split("\n");
    set.set(key, value.join("\n").trim());
  }
  if (set.get("user.name") && set.get("user.email")) return {};
  return {
    GIT_AUTHOR_NAME: FALLBACK.name,
    GIT_AUTHOR_EMAIL: FALLBACK.email,
    GIT_COMMITTER_NAME: FALLBACK.name,
    GIT_COMMITTER_EMAIL: FALLBACK.email,
  };
}

export async function keepTree(git: Git, o: KeepTreeOptions): Promise<KeptTree> {
  const at = await locateHead(git, o.cwd);
  if (at.head !== o.expectedHead) {
    throw new GitError("head-moved", `HEAD is ${at.head ?? "unborn"}, not ${o.expectedHead}`);
  }
  // The tree is an object here (a snapshot pinned it under a private ref); `commit-tree` refuses one
  // that isn't.
  const message = o.message.endsWith("\n") ? o.message : `${o.message}\n`;
  const commit = await git.text(["commit-tree", o.tree, "-p", o.expectedHead, "-F", "-"], {
    cwd: o.cwd,
    input: message,
    env: await identityEnv(git, o.cwd),
  });
  rememberTree(at, commit, o.tree);
  // Compare-and-set: a branch that moved since the check above is left alone.
  await git.run(["update-ref", "-m", "mythra: keep", "HEAD", commit, o.expectedHead], {
    cwd: o.cwd,
  });
  // quirk: GIT-005
  // Read HEAD and the branch again rather than trusting the exit codes.
  const { head: after, branch } = await locateHead(git, o.cwd);
  if (after !== commit) {
    throw new GitError("head-moved", `Kept ${commit}, but HEAD is now ${after ?? "unborn"}`);
  }
  // quirk: GIT-023
  // The commit landed; a failed index update is reported, not counted as a failed Keep.
  const { ok, ...lock } = await syncIndexToKept(git, o.cwd, o.expectedHead, commit);
  return { commit, branch, indexReset: ok, ...lock };
}
