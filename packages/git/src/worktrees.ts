import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteFolder } from "./disk.ts";
import { GitError } from "./errors.ts";
import { mergedInto } from "./merged.ts";
import { parseWorktreeList, type WorktreeRecord } from "./parse.ts";
import { normalizePath, resolveRealPath, samePath } from "./paths.ts";
import { locateRepo, readBranch, readHead, readStatus, resolveCommit } from "./repo.ts";
import { inRepoLane } from "./repo-lane.ts";
import { CHECKOUT_TIMEOUT_MS, type Git } from "./run.ts";

export const BRANCH_PREFIX = "mythra/";
/** Lives in the worktree's admin dir (`.git/worktrees/<name>/`), never in the working tree. */
const MARKER_FILE = "mythra-worktree.json";
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const SLUG = /^[a-z0-9][a-z0-9._-]{0,47}$/;
/**
 * How long `clearCutWorktree` waits for a Git command that outlived the engine. A lock that is there
 * for longer counts as one left by a Git that was killed.
 */
const GIT_BUSY_MS = 60_000;

/** What Mythra records when it creates a worktree; its presence is the ownership proof. */
export interface WorktreeMarker {
  v: 1;
  by: "mythra-code";
  id: string;
  path: string;
  branch: string;
  base: string;
  createdAt: number;
}

export interface SetupHook {
  /** Runs the project's setup command in `path`; must stop when `signal` aborts. */
  run(ctx: { path: string; branch: string; signal: AbortSignal }): Promise<void>;
  timeoutMs: number;
}

export type SetupResult =
  | { status: "ok"; ms: number }
  | { status: "failed"; ms: number; error: string }
  | { status: "timed-out"; ms: number };

export interface CreateWorktreeOptions {
  /** Any path inside the repository. */
  repo: string;
  /** Short folder the worktree goes under, e.g. `%LOCALAPPDATA%\Mythra\wt` (GIT-010). */
  root: string;
  /** Branch name after `mythra/`: lower-case letters, digits, `.`, `_`, `-`. */
  slug: string;
  /** Commit-ish to branch from. */
  base: string;
  setup?: SetupHook;
}

export interface CreatedWorktree extends WorktreeMarker {
  adminDir: string;
  setup: SetupResult | null;
}

export interface WorktreeEntry extends WorktreeRecord {
  main: boolean;
  /** Present only for worktrees Mythra created. */
  managed: WorktreeMarker | null;
}

export interface RemoveWorktreeOptions {
  repo: string;
  path: string;
  /** Remove despite uncommitted changes or unmerged commits. Never overrides ownership. */
  force?: boolean;
  /** Also delete the `mythra/` branch, bound to the tip seen here (GIT-021). */
  deleteBranch?: boolean;
  /**
   * Commits only this branch holds: `refuse` the removal (default, unless forced), or remove the
   * folder and `keepBranch` (never deleted, even when forced), so kept work stays reachable.
   */
  unmerged?: "refuse" | "keepBranch";
  /**
   * Where the caller expects the branch's work to be (`refs/heads/main`, or a commit): commits no
   * other branch holds still count as merged when they're on it by a squash or rebase (merged.ts).
   */
  mergedInto?: string;
}

export interface RemoveResult {
  branch: string;
  branchDeleted: boolean;
  /** Why the branch stayed, when it was asked to go. */
  branchKept?: string;
}

function shortId(): string {
  return Array.from(randomBytes(6), (b) => ID_ALPHABET.charAt(b % 36)).join("");
}

export function validateSlug(slug: string): void {
  if (!SLUG.test(slug) || slug.includes("..") || slug.endsWith(".lock") || slug.endsWith(".")) {
    throw new GitError("invalid", `Not a usable worktree name: ${JSON.stringify(slug)}`);
  }
}

export async function createWorktree(git: Git, o: CreateWorktreeOptions): Promise<CreatedWorktree> {
  validateSlug(o.slug);
  const repo = normalizePath(o.repo);
  const shortBranch = `${BRANCH_PREFIX}${o.slug}`;
  const branch = `refs/heads/${shortBranch}`;
  const base = await resolveCommit(git, repo, o.base);
  await mkdir(o.root, { recursive: true });
  // The real path, so the marker and Git agree on one spelling; never `\\?\` (GIT-009).
  const root = await resolveRealPath(o.root);
  let id = shortId();
  for (let i = 0; existsSync(path.join(root, id)); i++) {
    if (i > 8) throw new GitError("invalid", `No free worktree folder under ${root}`);
    id = shortId();
  }
  const wtPath = path.join(root, id);

  await inRepoLane(git, repo, async () => {
    // quirk: GIT-009
    // A folder deleted outside Mythra leaves a registration that blocks its branch; prune first.
    await git.run(["worktree", "prune"], { cwd: repo });
    await git.run(["worktree", "add", "--quiet", "-b", shortBranch, wtPath, base], {
      cwd: repo,
      timeoutMs: CHECKOUT_TIMEOUT_MS,
    });
  });

  const adminDir = normalizePath(
    await git.text(["rev-parse", "--absolute-git-dir"], { cwd: wtPath }),
  );
  const marker: WorktreeMarker = {
    v: 1,
    by: "mythra-code",
    id,
    path: wtPath,
    branch,
    base,
    createdAt: Date.now(),
  };
  await writeFile(path.join(adminDir, MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`);

  // quirk: GIT-005
  // A post-checkout hook may have moved HEAD after Git reported success: read it again.
  const [head, onBranch] = await Promise.all([readHead(git, wtPath), readBranch(git, wtPath)]);
  if (head !== base || onBranch !== branch) {
    throw new GitError(
      "head-moved",
      `Worktree created at ${wtPath}, but a hook moved it to ${onBranch ?? "a detached HEAD"} at ${head}`,
    );
  }
  const setup = o.setup ? await runSetup(o.setup, wtPath, branch) : null;
  return { ...marker, adminDir, setup };
}

/**
 * Removes what a `createWorktree` for `slug` left when the engine died in it, so it can be made
 * again: the worktree on its branch, whole or half made, and the branch. Only for one that nothing
 * has worked in; commits no other branch holds still refuse it (`unmerged`), and so does the branch
 * being checked out anywhere but under `root` (`not-owned`).
 */
export async function clearCutWorktree(
  git: Git,
  o: Pick<CreateWorktreeOptions, "repo" | "root" | "slug">,
): Promise<void> {
  validateSlug(o.slug);
  const repo = normalizePath(o.repo);
  const branch = `refs/heads/${BRANCH_PREFIX}${o.slug}`;
  const find = async () => (await listWorktrees(git, repo)).find((e) => e.branch === branch);
  let left = await find();
  for (const until = Date.now() + GIT_BUSY_MS; (await gitIsIn(left)) && Date.now() < until; ) {
    await sleep(250);
    left = await find();
  }
  if (left) {
    // It has no marker yet, so where it is says whose it is.
    const root = await resolveRealPath(o.root).catch(() => normalizePath(o.root));
    if (left.main || !samePath(path.dirname(left.path), root)) {
      throw new GitError("not-owned", `Mythra didn't make the folder with ${branch}: ${left.path}`);
    }
  }
  const tip = await branchTip(git, repo, branch);
  const own = tip ? await unmergedCount(git, repo, [tip], "HEAD", branch) : 0;
  if (own > 0) {
    throw new GitError("unmerged", `${own} commit(s) on ${branch} aren't on any other branch`);
  }
  const at = left?.path;
  if (at) {
    await inRepoLane(git, repo, async () => {
      // quirk: GIT-031
      await deleteFolder(at);
      // Twice: one left locked, by a Git that was killed, goes too.
      await git.run(["worktree", "remove", "--force", "--force", at], { cwd: repo });
    });
  }
  if (tip) await git.run(["update-ref", "-d", branch, tip], { cwd: repo });
}

/**
 * Whether a Git command is still making or filling a worktree: it keeps the worktree, or its index,
 * locked until it's done.
 * quirk: PLATFORM-038
 */
async function gitIsIn(w: WorktreeEntry | undefined): Promise<boolean> {
  if (!w) return false;
  if (w.locked) return true;
  const adminDir = await adminDirOf(w.path);
  return adminDir !== null && existsSync(path.join(adminDir, "index.lock"));
}

/** Run a caller-supplied setup hook under its own deadline; a failure is reported, not thrown. */
export async function runSetup(
  hook: SetupHook,
  wtPath: string,
  branch: string,
): Promise<SetupResult> {
  const controller = new AbortController();
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, hook.timeoutMs);
  });
  try {
    const done = hook
      .run({ path: wtPath, branch, signal: controller.signal })
      .then(() => "ok" as const);
    const outcome = await Promise.race([done, timedOut]);
    return outcome === "ok" ? { status: "ok", ms: ms() } : { status: "timed-out", ms: ms() };
  } catch (e) {
    return { status: "failed", ms: ms(), error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** Where Git keeps a linked worktree's own files; null for the main one, or one that has no folder. */
async function adminDirOf(wtPath: string): Promise<string | null> {
  const dotGit = await readFile(path.join(wtPath, ".git"), "utf8").catch(() => "");
  const match = /^gitdir: (.+?)\r?\n?$/.exec(dotGit);
  return match?.[1] ? path.resolve(wtPath, match[1]) : null;
}

async function readMarker(record: WorktreeRecord): Promise<WorktreeMarker | null> {
  const adminDir = await adminDirOf(record.path);
  return adminDir ? loadMarker(adminDir, record.path) : null;
}

async function loadMarker(adminDir: string, wtPath: string): Promise<WorktreeMarker | null> {
  try {
    const m = JSON.parse(
      await readFile(path.join(adminDir, MARKER_FILE), "utf8"),
    ) as WorktreeMarker;
    const valid =
      m.v === 1 &&
      m.by === "mythra-code" &&
      typeof m.path === "string" &&
      samePath(m.path, wtPath) &&
      typeof m.branch === "string" &&
      m.branch.startsWith(`refs/heads/${BRANCH_PREFIX}`) &&
      typeof m.base === "string";
    return valid ? m : null;
  } catch {
    return null;
  }
}

/** Every worktree of the repository, with Mythra's marker where there is one. */
export function listWorktrees(git: Git, repo: string): Promise<WorktreeEntry[]> {
  return inRepoLane(git, repo, () => readWorktrees(git, repo));
}

/** `listWorktrees`, for one that has the repository's lane. */
async function readWorktrees(git: Git, repo: string): Promise<WorktreeEntry[]> {
  const r = await git.run(["worktree", "list", "--porcelain", "-z"], { cwd: normalizePath(repo) });
  const records = parseWorktreeList(r.stdout);
  return Promise.all(
    records.map(async (rec, i) => ({
      ...rec,
      path: normalizePath(rec.path),
      main: i === 0,
      managed: i === 0 || rec.prunable ? null : await readMarker(rec),
    })),
  );
}

/** Commits reachable from `tips` that neither the base nor any other local branch holds. */
async function unmergedCount(git: Git, cwd: string, tips: string[], base: string, branch: string) {
  if (tips.length === 0) return 0;
  const out = await git.text(
    // `--exclude` before `--branches` matches names without the `refs/heads/` prefix.
    [
      "rev-list",
      "--count",
      ...tips,
      "--not",
      base,
      `--exclude=${branch.replace(/^refs\/heads\//, "")}`,
      "--branches",
    ],
    { cwd },
  );
  return Number.parseInt(out, 10);
}

async function branchTip(git: Git, cwd: string, ref: string): Promise<string | null> {
  const r = await git.run(["rev-parse", "-q", "--verify", `${ref}^{commit}`], {
    cwd,
    okCodes: [0, 1],
  });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

/**
 * Remove a worktree Mythra created. Refuses one without Mythra's marker (even when forced), and,
 * unless forced, one with uncommitted changes or commits no other branch holds.
 */
export async function removeWorktree(git: Git, o: RemoveWorktreeOptions): Promise<RemoveResult> {
  const repo = normalizePath(o.repo);
  if (samePath(repo, o.path)) throw new GitError("invalid", "Run removal from another checkout");
  return inRepoLane(git, repo, () => removeInLane(git, repo, o));
}

async function removeInLane(
  git: Git,
  repo: string,
  o: RemoveWorktreeOptions,
): Promise<RemoveResult> {
  const entries = await readWorktrees(git, repo);
  const entry = entries.find((e) => samePath(e.path, o.path));
  if (!entry) throw new GitError("not-found", `Not a worktree of this repository: ${o.path}`);
  // The marker is read before the folder's state is (the prunable case has no folder to read).
  const marker = entry.prunable ? await readMarkerFromCommonDir(git, repo, entry) : entry.managed;
  if (entry.main || !marker) {
    throw new GitError("not-owned", `Mythra didn't create this worktree: ${entry.path}`);
  }
  const branch = marker.branch;
  const tip = await branchTip(git, repo, branch);
  const tips = [...new Set([tip, entry.prunable ? null : entry.head].filter((t) => t !== null))];

  const keepUnmerged = o.unmerged === "keepBranch";
  let count =
    !o.force || keepUnmerged ? await unmergedCount(git, repo, tips, marker.base, branch) : 0;
  if (count > 0 && o.mergedInto !== undefined) {
    const into = o.mergedInto;
    const how = await Promise.all(tips.map((tip) => mergedInto(git, repo, { tip, target: into })));
    if (how.every((h) => h !== null)) count = 0;
  }
  const unmerged = `${count} commit(s) on ${branch} aren't on any other branch`;
  if (!o.force) {
    if (!entry.prunable && (await readStatus(git, entry.path)).length > 0) {
      throw new GitError("dirty", `Worktree has uncommitted changes: ${entry.path}`);
    }
    if (!entry.prunable && (await holdsSubmodules(git, entry.path))) {
      throw new GitError("dirty", `Worktree has submodules of its own: ${entry.path}`);
    }
    if (count > 0 && !keepUnmerged) throw new GitError("unmerged", unmerged);
  }

  if (entry.prunable) {
    await git.run(["worktree", "prune"], { cwd: repo });
  } else {
    if (entry.locked) throw new GitError("invalid", `This worktree is locked: ${entry.path}`);
    // quirk: GIT-031
    // Git would delete the files a junction leads to, so the folder goes without Git (checked above
    // like Git would) and Git only drops its registration.
    await deleteFolder(entry.path);
    await git.run(["worktree", "remove", "--force", entry.path], { cwd: repo });
  }

  if (!o.deleteBranch) return { branch, branchDeleted: false };
  if (count > 0 && keepUnmerged) return { branch, branchDeleted: false, branchKept: unmerged };
  if (tip === null) return { branch, branchDeleted: false, branchKept: "branch no longer exists" };
  const elsewhere = entries.some((e) => e !== entry && e.branch === branch);
  if (elsewhere)
    return { branch, branchDeleted: false, branchKept: "checked out in another worktree" };
  // quirk: GIT-021
  // Delete only the tip that was checked above; a branch that moved since is left alone.
  const r = await git.run(["update-ref", "-d", branch, tip], { cwd: repo, okCodes: [0, 1, 128] });
  return r.code === 0
    ? { branch, branchDeleted: true }
    : { branch, branchDeleted: false, branchKept: "branch moved after it was checked" };
}

/** Submodules checked out in the worktree: their repositories, commits included, go with it. */
async function holdsSubmodules(git: Git, wtPath: string): Promise<boolean> {
  const admin = await git.text(["rev-parse", "--absolute-git-dir"], { cwd: wtPath });
  return (await readdir(path.join(admin, "modules")).catch(() => [])).length > 0;
}

/** For a worktree whose folder is gone: find its admin dir by its recorded `gitdir`. */
async function readMarkerFromCommonDir(
  git: Git,
  repo: string,
  entry: WorktreeRecord,
): Promise<WorktreeMarker | null> {
  const admin = path.join((await locateRepo(git, repo)).commonDir, "worktrees");
  for (const name of await readdir(admin).catch(() => [] as string[])) {
    const dir = path.join(admin, name);
    const gitdir = await readFile(path.join(dir, "gitdir"), "utf8").catch(() => "");
    if (gitdir && samePath(path.dirname(gitdir.replace(/\r?\n$/, "")), entry.path)) {
      return loadMarker(dir, entry.path);
    }
  }
  return null;
}
