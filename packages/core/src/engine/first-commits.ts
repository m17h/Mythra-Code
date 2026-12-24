// Whether a project's repository has a commit (`Project.hasCommit`). A worktree starts from one, so the
// new-thread screen says where a thread will work from this, and it has to turn true when the first
// commit lands, whoever makes it. While a project has none, its Git folder is watched and HEAD is read
// again when a branch moves; there's no polling, and a project with a commit isn't watched. The other
// way (a branch without commits checked out later) is rare: it's read again when the engine starts, when
// the folder is added again and when a thread starts there.
// A plain folder may become a repository too (`git init` in a terminal): it's looked at when the engine
// starts, when it's added again and when a thread starts there, and watched for a `.git` meanwhile.
// quirk: GIT-019
import { existsSync, type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import type { Project } from "@mythra/protocol";
import type { EngineCore } from "./core.ts";
import type { GitPort } from "./ports.ts";
import { loadProject, parseDocs } from "./rows.ts";
import { Halted } from "./support.ts";
import { putAggregate, Tx } from "./tx.ts";

export const NO_COMMIT =
  "This repository has no commits yet, so there's nothing to make a worktree from.";

/** Whether HEAD has a commit in the repository at `path`; undefined when it can't be read. */
export async function hasCommit(git: GitPort, path: string): Promise<boolean | undefined> {
  const head = await git.headCommit?.(path).catch(() => undefined);
  return head === undefined ? undefined : head !== null;
}

/** What a project's folder is to Git. */
export type RepoNow = Pick<Project, "kind" | "hasCommit">;

/**
 * Reads it, or null when it can't be. A plain folder that's now inside someone's bigger repository stays
 * one: the project is that folder, not the repository around it.
 */
export async function repoNow(
  git: GitPort,
  p: Pick<Project, "kind" | "path">,
): Promise<RepoNow | null> {
  if (p.kind === "folder") {
    // Most have none, and then no command is needed to say so.
    if (!existsSync(join(p.path, ".git"))) return { kind: "folder" };
    const probe = await git.probe(p.path).catch(() => null);
    if (!probe) return null;
    if (probe.kind !== "git" || probe.root !== p.path) return { kind: "folder" };
  }
  const has = await hasCommit(git, p.path);
  return has === undefined ? null : { kind: "git", hasCommit: has };
}

export const differs = (p: RepoNow, now: RepoNow): boolean =>
  p.kind !== now.kind || p.hasCommit !== now.hasCommit;

/** What changes in a Git folder when HEAD gets a commit. Snapshots write objects and other refs. */
const HEAD_MOVED = /(^|\/)HEAD$|^packed-refs$|^refs\/heads(\/|$)|^reftable\//;

interface Watched {
  readonly path: string;
  watcher: FSWatcher | null;
  /** The folder isn't a repository yet: it's watched itself, until it has a `.git`. */
  readonly plain: boolean;
  /** A read is running, and another was asked for since it began. */
  reading: boolean;
  again: boolean;
}

export class FirstCommits {
  readonly #core: EngineCore;
  readonly #watched = new Map<string, Watched>();
  readonly #work = new Set<Promise<void>>();
  #closed = false;

  constructor(core: EngineCore) {
    this.#core = core;
    core.committed.add((tx) => {
      for (const op of tx.changes) {
        if (op.op === "upsert" && op.ref.type === "project") this.#follow(op.value as Project);
      }
    });
  }

  /** Reads every project's repository once, in the background: it may have changed since. */
  start(): void {
    this.#track(this.#readAll());
  }

  /** Stops watching and waits for a running read, which holds the folder open on Windows. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const id of [...this.#watched.keys()]) this.#drop(id);
    await Promise.all(this.#work);
  }

  async #readAll(): Promise<void> {
    const rows = await this.#core.store.all(
      "SELECT doc FROM projects WHERE state = 'ready' AND builtin IS NULL",
    );
    for (const p of parseDocs<Project>(rows)) {
      if (this.#closed) return;
      const now = await repoNow(this.#core.ports.git, p);
      if (now && differs(p, now)) await this.#write(p.id, now);
      else this.#follow(p);
    }
  }

  #follow(p: Project): void {
    const plain = p.kind === "folder";
    const waits = p.state === "ready" && !p.builtin && (plain || p.hasCommit === false);
    const had = this.#watched.get(p.id);
    if (waits && !this.#closed && had?.plain === plain && had.path === p.path) return;
    this.#drop(p.id);
    if (!waits || this.#closed) return;
    const w: Watched = { path: p.path, plain, watcher: null, reading: false, again: false };
    this.#watched.set(p.id, w);
    this.#track(this.#watch(p.id, w));
  }

  #drop(id: string): void {
    this.#watched.get(id)?.watcher?.close();
    this.#watched.delete(id);
  }

  async #watch(id: string, w: Watched): Promise<void> {
    const inside = join(w.path, ".git");
    // A folder without one: only its own entries are watched, and only for that name.
    const waiting = w.plain && !existsSync(inside);
    try {
      const plain = waiting ? w.path : inside;
      const dir = w.plain ? plain : await this.#core.ports.git.gitFolder?.(w.path);
      if (!dir || this.#watched.get(id) !== w) return;
      w.watcher = watch(dir, { recursive: !waiting, persistent: false }, (_type, name) => {
        if (waiting) {
          if (this.#watched.get(id) !== w || !existsSync(inside)) return;
          w.watcher?.close();
          this.#track(this.#watch(id, w));
          return;
        }
        // No name: the system lost count of what changed. While `git init` runs, anything may be the last.
        const moved = w.plain || name === null || HEAD_MOVED.test(name.replaceAll("\\", "/"));
        if (moved) this.#moved(id, w);
      });
      w.watcher.on("error", (err) => {
        w.watcher?.close();
        this.#core.log(`${dir} isn't watched for Git any more`, err);
      });
    } catch (err) {
      this.#core.log(`${w.path} can't be watched for Git`, err);
    }
    // One may have landed before the watch began.
    this.#moved(id, w);
  }

  #moved(id: string, w: Watched): void {
    w.again = true;
    if (!w.reading) this.#track(this.#read(id, w));
  }

  async #read(id: string, w: Watched): Promise<void> {
    w.reading = true;
    try {
      while (w.again && this.#watched.get(id) === w) {
        w.again = false;
        const kind = w.plain ? "folder" : "git";
        const now = await repoNow(this.#core.ports.git, { kind, path: w.path });
        if (now?.kind === "git" && (w.plain || now.hasCommit)) await this.#write(id, now);
      }
    } finally {
      w.reading = false;
    }
  }

  #write(id: string, now: RepoNow): Promise<void> {
    return this.#core.global.run(async () => {
      const p = await loadProject(this.#core.store, id);
      if (!p || !differs(p, now)) return;
      const tx = new Tx();
      putAggregate(tx, "project", { ...p, ...now }, p.rev);
      await this.#core.commit(tx);
    });
  }

  #track(work: Promise<void>): void {
    const done: Promise<void> = work
      .catch((err) => {
        if (!(err instanceof Halted) && !this.#closed) {
          this.#core.log("reading whether a project has a commit failed", err);
        }
      })
      .finally(() => this.#work.delete(done));
    this.#work.add(done);
  }
}
