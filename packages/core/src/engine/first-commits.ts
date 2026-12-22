// Whether a project's repository has a commit (`Project.hasCommit`). A worktree starts from one, so the
// new-thread screen says where a thread will work from this, and it has to turn true when the first
// commit lands, whoever makes it. While a project has none, its Git folder is watched and HEAD is read
// again when a branch moves; there's no polling, and a project with a commit isn't watched. The other
// way (a branch without commits checked out later) is rare: it's read again when the engine starts, when
// the folder is added again and when a thread starts there.
// quirk: GIT-019
import { type FSWatcher, watch } from "node:fs";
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

/** What changes in a Git folder when HEAD gets a commit. Snapshots write objects and other refs. */
const HEAD_MOVED = /(^|\/)HEAD$|^packed-refs$|^refs\/heads(\/|$)|^reftable\//;

interface Watched {
  readonly path: string;
  watcher: FSWatcher | null;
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
      "SELECT doc FROM projects WHERE kind = 'git' AND state = 'ready'",
    );
    for (const p of parseDocs<Project>(rows)) {
      if (this.#closed) return;
      const has = await hasCommit(this.#core.ports.git, p.path);
      if (has !== undefined && has !== p.hasCommit) await this.#write(p.id, has);
      else this.#follow(p);
    }
  }

  #follow(p: Project): void {
    const waits = p.kind === "git" && p.state === "ready" && p.hasCommit === false;
    if (!waits || this.#closed) {
      this.#drop(p.id);
      return;
    }
    if (this.#watched.has(p.id)) return;
    const w: Watched = { path: p.path, watcher: null, reading: false, again: false };
    this.#watched.set(p.id, w);
    this.#track(this.#watch(p.id, w));
  }

  #drop(id: string): void {
    this.#watched.get(id)?.watcher?.close();
    this.#watched.delete(id);
  }

  async #watch(id: string, w: Watched): Promise<void> {
    try {
      const dir = await this.#core.ports.git.gitFolder?.(w.path);
      if (!dir || this.#watched.get(id) !== w) return;
      w.watcher = watch(dir, { recursive: true, persistent: false }, (_type, name) => {
        // No name: the system lost count of what changed.
        if (name === null || HEAD_MOVED.test(name.replaceAll("\\", "/"))) this.#moved(id, w);
      });
      w.watcher.on("error", (err) => {
        w.watcher?.close();
        this.#core.log(`${dir} isn't watched for a first commit any more`, err);
      });
    } catch (err) {
      this.#core.log(`${w.path} can't be watched for a first commit`, err);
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
        if (await hasCommit(this.#core.ports.git, w.path)) await this.#write(id, true);
      }
    } finally {
      w.reading = false;
    }
  }

  #write(id: string, has: boolean): Promise<void> {
    return this.#core.global.run(async () => {
      const p = await loadProject(this.#core.store, id);
      if (!p || p.hasCommit === has) return;
      const tx = new Tx();
      putAggregate(tx, "project", { ...p, hasCommit: has }, p.rev);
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
