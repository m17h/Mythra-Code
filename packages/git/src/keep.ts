// Keep (product.md §2.9): a reviewed commit of an exact tree on top of the checkout's HEAD. The
// tree is committed as an object (`commit-tree`), so what lands is byte for byte what was reviewed,
// whatever the working tree holds now; no hook runs, so none can change it. The branch moves only
// from the HEAD the caller checked (a compare-and-set), and the index is reset to the new commit so
// `git status` shows later edits as uncommitted and nothing else. Nothing is pushed or merged.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GitError } from "./errors.ts";
import { toGitEnvPath } from "./paths.ts";
import { readBranch, readHead, resolveCommit } from "./repo.ts";
import type { Env, Git } from "./run.ts";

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
  const raw = await git.run(
    ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--raw", o.from, o.to],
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
  const tmp = await mkdtemp(path.join(os.tmpdir(), "mythra-keep-"));
  try {
    const env = { GIT_INDEX_FILE: toGitEnvPath(path.join(tmp, "keep.index")) };
    await git.run(["read-tree", o.onto], { cwd, env });
    if (entries.length) {
      await git.run(["update-index", "-z", "--index-info"], {
        cwd,
        env,
        input: `${entries.join("\0")}\0`,
      });
    }
    return await git.text(["write-tree"], { cwd, env });
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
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
  /** False when the commit landed but resetting the index to it failed (GIT-023). */
  indexReset: boolean;
}

/** Command-local identity, used only when the user's own isn't complete. Never written to config. */
const FALLBACK = { name: "Mythra Code", email: "mythra-code@localhost" };

async function configValue(git: Git, cwd: string, key: string): Promise<string> {
  const r = await git.run(["config", "--get", key], { cwd, okCodes: [0, 1] });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : "";
}

// quirk: GIT-018
// A commit needs an identity: the user's when it's complete, else a command-local one.
async function identityEnv(git: Git, cwd: string): Promise<Env> {
  const [name, email] = await Promise.all([
    configValue(git, cwd, "user.name"),
    configValue(git, cwd, "user.email"),
  ]);
  if (name && email) return {};
  return {
    GIT_AUTHOR_NAME: FALLBACK.name,
    GIT_AUTHOR_EMAIL: FALLBACK.email,
    GIT_COMMITTER_NAME: FALLBACK.name,
    GIT_COMMITTER_EMAIL: FALLBACK.email,
  };
}

export async function keepTree(git: Git, o: KeepTreeOptions): Promise<KeptTree> {
  const head = await readHead(git, o.cwd);
  if (head !== o.expectedHead) {
    throw new GitError("head-moved", `HEAD is ${head ?? "unborn"}, not ${o.expectedHead}`);
  }
  // The tree must exist as an object here (a snapshot pinned it under a private ref).
  await git.run(["cat-file", "-e", `${o.tree}^{tree}`], { cwd: o.cwd });
  const message = o.message.endsWith("\n") ? o.message : `${o.message}\n`;
  const commit = await git.text(["commit-tree", o.tree, "-p", o.expectedHead, "-F", "-"], {
    cwd: o.cwd,
    input: message,
    env: await identityEnv(git, o.cwd),
  });
  // Compare-and-set: a branch that moved since the check above is left alone.
  await git.run(["update-ref", "-m", "mythra: keep", "HEAD", commit, o.expectedHead], {
    cwd: o.cwd,
  });
  // quirk: GIT-005
  // Read HEAD and the branch again rather than trusting the exit codes.
  const [after, branch] = await Promise.all([readHead(git, o.cwd), readBranch(git, o.cwd)]);
  if (after !== commit) {
    throw new GitError("head-moved", `Kept ${commit}, but HEAD is now ${after ?? "unborn"}`);
  }
  // quirk: GIT-023
  // The commit landed; a failed index refresh is reported, not counted as a failed Keep.
  const reset = await git.run(["reset", "-q"], { cwd: o.cwd, okCodes: [0, 1, 128] });
  return { commit, branch, indexReset: reset.code === 0 };
}
