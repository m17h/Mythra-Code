// Keep (product.md §2.9): a reviewed commit of an exact tree on top of the checkout's HEAD. The
// tree is committed as an object (`commit-tree`), so what lands is byte for byte what was reviewed,
// whatever the working tree holds now; no hook runs, so none can change it. The branch moves only
// from the HEAD the caller checked (a compare-and-set). Then only the index entries of the paths the
// commit changed are set as the commit has them, so `git status` shows later edits as uncommitted,
// and whatever else the user had staged stays staged. Nothing is pushed or merged.
import { createHash } from "node:crypto";
import path from "node:path";
import { GitError, isGitError } from "./errors.ts";
import { type GitIdentity, identityVars } from "./identity.ts";
import { onceIndexIsFree } from "./index-lock.ts";
import { knownHead, knownLocation, newCommit, rememberTree } from "./known-repo.ts";
import { normalizePath, toGitEnvPath } from "./paths.ts";
import { locateHead } from "./repo.ts";
import type { Env, Git } from "./run.ts";
import { withScratch } from "./scratch.ts";
import { rawTreeDiff } from "./tree-diff.ts";

export interface CommitInfo {
  id: string;
  tree: string;
  parents: string[];
}

const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A commit's id, tree and parents, from the object itself (plumbing: runs no repository program). */
export async function readCommit(git: Git, cwd: string, rev: string): Promise<CommitInfo> {
  if (rev === "" || rev.startsWith("-") || /[\r\n]/.test(rev)) {
    throw new GitError("invalid", `Not a revision: ${rev}`);
  }
  const loc = await knownLocation(normalizePath(cwd));
  const named = rev === "HEAD" && loc ? (await knownHead(loc))?.head : rev;
  const own = loc && named && FULL_ID.test(named) ? await newCommit(loc, named) : null;
  const { id, body } =
    named && own !== null ? { id: named, body: own } : await askCommit(git, cwd, rev);
  const head = body.slice(0, body.indexOf("\n\n") === -1 ? body.length : body.indexOf("\n\n"));
  let tree = "";
  const parents: string[] = [];
  for (const line of head.split("\n")) {
    if (line.startsWith("tree ")) tree = line.slice(5).trim();
    else if (line.startsWith("parent ")) parents.push(line.slice(7).trim());
  }
  if (!tree) throw new GitError("invalid", `Not a commit: ${rev}`);
  if (loc) rememberTree(loc, id, tree);
  return { id, tree, parents };
}

async function askCommit(git: Git, cwd: string, rev: string) {
  const out = await git.text(["cat-file", "--batch"], { cwd, input: `${rev}^{commit}\n` });
  // `<id> commit <size>`, then the commit; or that it's missing.
  const id = /^([0-9a-f]{40}|[0-9a-f]{64}) commit \d+\n/.exec(out)?.[1];
  if (!id) throw new GitError("not-found", `No such commit: ${rev}`);
  return { id, body: out.slice(out.indexOf("\n") + 1) };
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

/** A path that differs between two trees (or a tree and the index), `<mode> <blob>` on each side. */
export interface ChangedPath {
  file: string;
  from: string;
  to: string;
}

const RAW = ["-z", "--no-renames", "--no-ext-diff", "--raw"];

/** Every path that differs between two trees (or commits). */
export async function changedPaths(
  git: Git,
  cwd: string,
  from: string,
  to: string,
): Promise<ChangedPath[]> {
  if (from === to) return [];
  return parseRaw(await rawTreeDiff(git, cwd, from, to));
}

/** Every path the checkout's index has another way than HEAD: `from` is HEAD's side. Takes no lock. */
export async function stagedChanges(git: Git, cwd: string): Promise<ChangedPath[]> {
  return parseRaw((await git.run(["diff-index", "--cached", ...RAW, "HEAD"], { cwd })).stdout);
}

function parseRaw(raw: Buffer): ChangedPath[] {
  const fields = raw.toString("utf8").split("\0");
  const out: ChangedPath[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // `:<mode> <mode> <blob> <blob> <status>`
    const [oldMode, newMode, oldOid, newOid] = (fields[i] as string).slice(1).split(" ");
    const file = fields[i + 1] as string;
    out.push({ file, from: `${oldMode} ${oldOid}`, to: `${newMode} ${newOid}` });
  }
  return out;
}

/** The `update-index --index-info` line that sets a path as `to` has it; mode 0 removes it. */
export const indexEntry = (c: ChangedPath): string => `${c.to.replace(/^0+ /, "0 ")}\t${c.file}`;

async function changedEntries(git: Git, cwd: string, from: string, to: string): Promise<string[]> {
  return (await changedPaths(git, cwd, from, to)).map(indexEntry);
}

export interface IndexSync {
  ok: boolean;
  lock?: string;
  /** When not `ok`: what the index had for the commit's paths (`stagedMark`), for `finishKeep`. */
  staged?: string;
}

/** Sums up what the index has for `paths`, so that `finishKeep` sees whether anyone staged them since. */
export function stagedMark(staged: readonly ChangedPath[], paths: ReadonlySet<string>): string {
  const hash = createHash("sha256");
  for (const c of staged) if (paths.has(c.file)) hash.update(`${indexEntry(c)}\0`);
  return hash.digest("hex");
}

/**
 * Sets these entries in the checkout's own index, and nothing else in it. A refresh then restores
 * stat data, so `git status` needn't re-hash the files; `refresh: false` when `moveFiles` comes next,
 * which does that first. False when Git refused; throws `index-locked`.
 */
export async function setIndexEntries(
  git: Git,
  cwd: string,
  entries: readonly string[],
  o: { refresh?: boolean } = {},
): Promise<boolean> {
  if (entries.length > 0) {
    const input = `${entries.join("\0")}\0`;
    const set = await onceIndexIsFree(() =>
      git.run(["update-index", "-z", "--index-info"], { cwd, input, okCodes: [0, 1, 128] }),
    );
    if (set.code !== 0) return false;
  }
  if (o.refresh === false) return true;
  // Exit 1 means some files differ from the index (later edits), 128 that another Git command has it now.
  // The entries are right either way, and `git status` refreshes by itself.
  await git.run(["update-index", "-q", "--refresh"], { cwd, okCodes: [0, 1, 128] });
  return true;
}

/**
 * After Keep: the checkout's own index gets the kept commit's entries for exactly the paths that
 * commit changed (from its parent), so they no longer show as staged reversals. Every other entry,
 * including what the user staged before or during the task, is left as it was. `ok` is false when Git
 * refused; `lock` is the `index.lock` another Git command kept for seconds, when that was why. Doing it
 * again changes nothing, so a Keep that was cut short after its commit finishes with it.
 */
export async function syncIndexToKept(
  git: Git,
  cwd: string,
  parent: string,
  commit: string,
): Promise<IndexSync> {
  let paths: ChangedPath[] = [];
  let lock: string | null = null;
  try {
    paths = await changedPaths(git, cwd, parent, commit);
    if (await setIndexEntries(git, cwd, paths.map(indexEntry))) return { ok: true };
  } catch (err) {
    lock = isGitError(err, "index-locked") ? err.lockFile : null;
  }
  // quirk: PLATFORM-074
  const files = new Set(paths.map((c) => c.file));
  const staged = await stagedChanges(git, cwd).then(
    (all) => stagedMark(all, files),
    () => "",
  );
  return { ok: false, staged, ...(lock === null ? {} : { lock }) };
}

export interface KeepTreeOptions {
  /** The checkout (worktree or project folder). */
  cwd: string;
  /** The tree to commit, exactly. */
  tree: string;
  /** HEAD must still be this commit; it becomes the parent. */
  expectedHead: string;
  message: string;
  /** Who commits when Git has no complete identity (default: a stand-in for Mythra). */
  who?: GitIdentity | undefined;
}

export interface KeptTree {
  commit: string;
  /** The full ref HEAD points at, or null when detached. */
  branch: string | null;
  /** False when the commit landed but updating the index for it failed (GIT-023). */
  indexReset: boolean;
  /** The `index.lock` in the way, when that was why. */
  lock?: string;
  /** When the index wasn't updated: what it had for the commit's paths, for `finishKeep`. */
  staged?: string;
}

/** Command-local identity, used only when the user's own isn't complete. Never written to config. */
const FALLBACK = { name: "Mythra Code", email: "mythra-code@localhost" };

// quirk: GIT-018
// A commit needs an identity: the user's when it's complete, else a command-local one.
export async function identityEnv(
  git: Git,
  cwd: string,
  fallback: GitIdentity = FALLBACK,
): Promise<Env> {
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
  return set.get("user.name") && set.get("user.email") ? {} : identityVars(fallback);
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
    env: await identityEnv(git, o.cwd, o.who),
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
  const { ok, ...why } = await syncIndexToKept(git, o.cwd, o.expectedHead, commit);
  return { commit, branch, indexReset: ok, ...why };
}
