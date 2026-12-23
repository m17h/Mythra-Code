// Throwaway checkouts (M4.4): a folder that holds exactly one pinned tree while something runs in
// it, and is gone afterwards whatever happened. It's a linked worktree of the repository, detached
// at the snapshot's commit, so tools that ask Git behave as they do in an attempt's own worktree. It
// has no branch, so nothing of it is left in the repository either.
//
// Nothing leaks. A record naming the repository is written before the folder and deleted after it, so
// what a crash left behind, or a folder Windows wouldn't delete yet, is found again (`sweep`). A
// folder's path comes from its record's own name, never from what a file says.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { deleteFolder } from "./disk.ts";
import { GitError, isGitError } from "./errors.ts";
import { rememberWorktree } from "./known-repo.ts";
import { normalizePath, resolveRealPath, samePath } from "./paths.ts";
import { locateHead, locateRepo } from "./repo.ts";
import { inRepoLane } from "./repo-lane.ts";
import { CHECKOUT_TIMEOUT_MS, type Git } from "./run.ts";
import { captureTrees } from "./snapshots.ts";
import { writeOutside } from "./sparse.ts";
import { listWorktrees } from "./worktrees.ts";

export interface PinnedTree {
  /** Any checkout of the repository. */
  repo: string;
  /** The commit the tree was captured on. */
  head: string;
  tree: string;
}

export interface DisposableOptions {
  signal?: AbortSignal | undefined;
  /** The folder couldn't be deleted yet. The result stands, and `sweep` tries again. */
  onLeft?: ((err: unknown) => void) | undefined;
}

const ID = /^([0-9a-f]{8})\.json$/;

export class DisposableTrees {
  readonly #git: Git;
  readonly #root: string;
  /** Folders this process is using; the rest are leftovers. */
  readonly #inUse = new Set<string>();

  /** `root` belongs to this object alone: one engine, one data folder. */
  constructor(git: Git, root: string) {
    this.#git = git;
    this.#root = root;
  }

  /** Runs `task` in a folder holding exactly `at.tree`. The folder is gone when this settles. */
  async use<T>(
    at: PinnedTree,
    task: (dir: string) => Promise<T>,
    o: DisposableOptions = {},
  ): Promise<T> {
    const id = randomBytes(4).toString("hex");
    const repo = normalizePath(at.repo);
    await mkdir(this.#root, { recursive: true });
    this.#inUse.add(id);
    try {
      await writeFile(this.#record(id), JSON.stringify({ repo }), { flag: "wx" });
      const dir = await this.#dir(id);
      await this.#create({ ...at, repo }, dir, o.signal);
      return await task(dir);
    } finally {
      await this.#remove(id, repo).catch((err: unknown) => o.onLeft?.(err));
      this.#inUse.delete(id);
    }
  }

  /** Removes what earlier runs left. Returns the errors; what failed is tried again next time. */
  async sweep(): Promise<unknown[]> {
    const errors: unknown[] = [];
    for (const name of await readdir(this.#root).catch(() => [] as string[])) {
      const id = ID.exec(name)?.[1];
      if (!id || this.#inUse.has(id)) continue;
      this.#inUse.add(id);
      await this.#remove(id, await this.#repoOf(id)).catch((err: unknown) => errors.push(err));
      this.#inUse.delete(id);
    }
    return errors;
  }

  #record(id: string): string {
    return path.join(this.#root, `${id}.json`);
  }

  /** The real path, so Git and Mythra spell it the same. */
  async #dir(id: string): Promise<string> {
    return path.join(await resolveRealPath(this.#root), id);
  }

  async #create(at: PinnedTree, dir: string, signal: AbortSignal | undefined): Promise<void> {
    const git = this.#git;
    const o = { timeoutMs: CHECKOUT_TIMEOUT_MS, ...(signal ? { signal } : {}) };
    // Without a checkout no hook runs either; the tree is written straight from its objects.
    const add = ["worktree", "add", "--quiet", "--detach", "--no-checkout", dir, at.head];
    await inRepoLane(git, at.repo, () => git.run(add, { ...o, cwd: at.repo }));
    await rememberWorktree(await locateRepo(git, at.repo), dir);
    await git.run(["read-tree", "--reset", "-u", at.tree], { ...o, cwd: dir });
    const loc = await locateHead(git, dir);
    await writeOutside(git, loc, at.head, at.tree);
    // Hashed again from disk: what runs here is evidence about this exact tree.
    const now = await captureTrees(git, loc);
    if (now.tree !== at.tree) {
      throw new GitError("restore-mismatch", `The copy of ${at.tree} came out as ${now.tree}`);
    }
  }

  /** The folder, then Git's registration, then the record: a failure keeps the record. */
  async #remove(id: string, repo: string | null): Promise<void> {
    const dir = await this.#dir(id);
    await deleteFolder(dir);
    if (repo !== null && existsSync(repo)) await this.#unregister(repo, dir);
    await rm(this.#record(id), { force: true });
  }

  /** Drops the registration of a folder that's gone. */
  async #unregister(repo: string, dir: string): Promise<void> {
    try {
      // Forced twice: a crash while Git was adding it leaves it locked. 128: it isn't registered.
      const args = ["worktree", "remove", "--force", "--force", dir];
      const r = await inRepoLane(this.#git, repo, () =>
        this.#git.run(args, { cwd: repo, okCodes: [0, 128] }),
      );
      if (r.code === 0) return;
      if (!(await listWorktrees(this.#git, repo)).some((w) => samePath(w.path, dir))) return;
      throw new GitError("git-failed", `Git still lists ${dir}: ${r.stderr.trim()}`);
    } catch (err) {
      if (!isGitError(err, "not-a-repo")) throw err;
    }
  }

  /** Null for a record cut short by a crash: Git hadn't been asked for the folder yet. */
  async #repoOf(id: string): Promise<string | null> {
    try {
      const { repo } = JSON.parse(await readFile(this.#record(id), "utf8")) as { repo?: unknown };
      return typeof repo === "string" ? repo : null;
    } catch {
      return null;
    }
  }
}
