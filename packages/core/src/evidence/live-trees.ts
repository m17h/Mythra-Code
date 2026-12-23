// The files of the checkouts someone has open, each as a Git tree (lifecycle.md §9.3, M4.2). A folder
// is watched; an edit that counts puts its tree out of date until it's read again. This only knows
// folders and trees: whether a read is worth it is the evidence service's call (service.ts).
import { type FSWatcher, watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { ClockPort, GitPort } from "../engine/ports.ts";
import { TIMERS } from "../lifecycle/types.ts";

/** What's known of a checkout's files. */
export interface LiveFiles {
  /** Their tree, or null when it isn't known (not read yet, or it can't be). */
  readonly tree: string | null;
  /** They changed after `tree` was read and haven't been read again. */
  readonly behind: boolean;
}

export const UNKNOWN_FILES: LiveFiles = { tree: null, behind: false };

/** The service's side: both are about one watched folder. */
export interface LiveTreesListener {
  /** An edit put the folder's tree out of date. */
  edited(path: string): void;
  /** What `known` says about it changed. */
  changed(path: string): void;
}

export interface LiveTreesOptions {
  git: Pick<GitPort, "liveTree" | "hashTree" | "ignoredPaths">;
  clock: ClockPort;
  log(message: string, err?: unknown): void;
}

/** Past this many changed files at once, listing them costs more than reading the tree. */
const MAX_LISTED = 1_000;
/** While nothing is current, a folder rests this many times as long as its last read took. */
const REST_FACTOR = 4;
const GIT_FOLDER = /(^|\/)\.git(\/|$)/;

interface Folder {
  readonly path: string;
  watcher: FSWatcher | null;
  tree: string | null;
  /** When the read behind `tree` began, and the last edit that counts (both in `#moment`s). */
  readAt: number;
  editedAt: number;
  /** The last read failed: nothing is read again before something changes. */
  failed: boolean;
  /** Changed files nobody has looked at yet, by event; "any" when they can't be listed. */
  seen: Map<string, string> | "any" | null;
  seenAt: number;
  /** When the first of them came, on the clock. */
  since: number;
  /** Until when a patient read waits, on the clock. */
  restUntil: number;
  look: (() => void) | null;
  later: (() => void) | null;
}

interface Read {
  /** Settles with the read, whether it worked or not. */
  done: Promise<void>;
  /** The read that starts after this one, for whoever asked while it ran. */
  next: Promise<string> | null;
}

export class LiveTrees {
  readonly #o: LiveTreesOptions;
  readonly #folders = new Map<string, Folder>();
  readonly #reads = new Map<string, Read>();
  /** Folders being removed: not watched again until that's over. */
  readonly #leaving = new Set<string>();
  #listener: LiveTreesListener = { edited() {}, changed() {} };
  /** Orders reads and events without a clock: each gets the next moment. */
  #moment = 0;
  #closed = false;

  constructor(o: LiveTreesOptions) {
    this.#o = o;
  }

  listen(l: LiveTreesListener): void {
    this.#listener = l;
  }

  known(path: string): LiveFiles {
    const f = this.#folders.get(path);
    return f?.tree ? { tree: f.tree, behind: f.editedAt > f.readAt } : UNKNOWN_FILES;
  }

  /** Watches exactly these folders from now on. A new one's tree isn't known until it's read. */
  follow(paths: ReadonlySet<string>): void {
    for (const f of [...this.#folders.values()]) if (!paths.has(f.path)) this.#drop(f);
    if (this.#closed) return;
    for (const p of paths) if (!this.#folders.has(p) && !this.#leaving.has(p)) this.#add(p);
  }

  /**
   * Reads a watched folder if its tree isn't known or is out of date. `patient`: only putting the
   * files back could change an answer, so a folder that never rests isn't read all the time.
   */
  refresh(path: string, patient: boolean): void {
    const f = this.#folders.get(path);
    if (!f || f.failed || this.#reads.has(path)) return;
    if (f.tree !== null && f.editedAt <= f.readAt) return;
    const wait = patient ? f.restUntil - this.#o.clock.now() : 0;
    if (wait > 0) {
      f.later ??= this.#o.clock.setTimer(wait, () => {
        f.later = null;
        if (this.#folders.get(path) === f) this.#listener.edited(path);
      });
      return;
    }
    this.read(path).catch((err) => this.#o.log(`the files in ${path} couldn't be read`, err));
  }

  /** The folder's tree, from a read that begins after this call; callers that wait share it. */
  read(path: string): Promise<string> {
    const running = this.#reads.get(path);
    if (!running) return this.#read(path);
    running.next ??= running.done.then(() => this.#read(path));
    return running.next;
  }

  /** The moment a read of files begins, for `learned`. */
  begin(): number {
    return ++this.#moment;
  }

  /** A read that began at `at` found this tree (a turn's snapshot, a command's own read). */
  learned(path: string, tree: string, at: number): void {
    const f = this.#folders.get(path);
    if (!f || at < f.readAt) return;
    const before = this.known(path);
    f.tree = tree;
    f.readAt = at;
    f.failed = false;
    // What changed before the read began is in it, so nobody needs to look at it any more.
    if (f.seen && f.seenAt < at) this.#forget(f);
    const now = this.known(path);
    if (now.tree !== before.tree || now.behind !== before.behind) this.#listener.changed(path);
  }

  /** Runs `remove` with the folder let go of: Windows can't delete one that's watched or read. */
  async leaving<T>(path: string, remove: () => Promise<T>): Promise<T> {
    const f = this.#folders.get(path);
    if (f) this.#drop(f);
    this.#leaving.add(path);
    try {
      while (this.#reads.has(path)) await this.#reads.get(path)?.done;
      const r = await remove();
      this.#leaving.delete(path);
      return r;
    } catch (err) {
      this.#leaving.delete(path);
      if (f && !this.#closed) this.#add(path);
      throw err;
    } finally {
      if (f) this.#listener.changed(path);
    }
  }

  /** Resolves when no read is running. */
  async idle(): Promise<void> {
    while (this.#reads.size > 0) await Promise.all([...this.#reads.values()].map((r) => r.done));
  }

  /** Stops watching and waits for a running read: it holds the folder open on Windows. */
  async close(): Promise<void> {
    this.#closed = true;
    this.follow(new Set());
    await this.idle();
  }

  #add(path: string): void {
    const f: Folder = {
      path,
      watcher: null,
      tree: null,
      readAt: 0,
      editedAt: 0,
      failed: false,
      seen: null,
      seenAt: 0,
      since: 0,
      restUntil: 0,
      look: null,
      later: null,
    };
    try {
      f.watcher = watch(path, { recursive: true, persistent: false }, (type, name) =>
        this.#event(f, type, name),
      );
    } catch (err) {
      // Without a watcher nothing would say that a tree is out of date, so it stays unknown.
      this.#o.log(`the files in ${path} can't be watched`, err);
      return;
    }
    f.watcher.on("error", (err) => {
      if (this.#folders.get(path) !== f) return;
      this.#o.log(`the files in ${path} aren't watched any more`, err);
      this.#drop(f);
      this.#listener.changed(path);
    });
    this.#folders.set(path, f);
  }

  #drop(f: Folder): void {
    this.#folders.delete(f.path);
    this.#forget(f);
    f.later?.();
    f.watcher?.close();
  }

  #forget(f: Folder): void {
    f.look?.();
    f.look = null;
    f.seen = null;
  }

  #event(f: Folder, type: string, name: string | null): void {
    const file = name?.replaceAll("\\", "/") ?? null;
    if (file !== null && GIT_FOLDER.test(file)) return;
    const now = this.#o.clock.now();
    if (!f.seen) f.since = now;
    f.seenAt = this.begin();
    f.seen ??= new Map();
    // No name: the system lost count of what changed.
    if (file === null || (f.seen !== "any" && f.seen.size >= MAX_LISTED)) f.seen = "any";
    else if (f.seen !== "any" && f.seen.get(file) !== "rename") f.seen.set(file, type);
    f.look?.();
    const quiet = Math.min(TIMERS.T_treeDebounce, f.since + TIMERS.T_treeMaxWait - now);
    f.look = this.#o.clock.setTimer(Math.max(0, quiet), () => void this.#look(f));
  }

  /** The folder went quiet, or didn't for too long: does what changed count? */
  async #look(f: Folder): Promise<void> {
    const { seen, seenAt } = f;
    this.#forget(f);
    if (!seen || !(await this.#counts(f.path, seen)) || this.#folders.get(f.path) !== f) return;
    f.editedAt = Math.max(f.editedAt, seenAt);
    f.failed = false;
    if (f.editedAt > f.readAt) this.#listener.edited(f.path);
  }

  /** Whether any of these can change the tree: something Git doesn't ignore. */
  async #counts(root: string, seen: Map<string, string> | "any"): Promise<boolean> {
    if (seen === "any") return true;
    try {
      const ignored = await this.#o.git.ignoredPaths?.(root, [...seen.keys()]);
      for (const [file, type] of seen) {
        if (ignored?.has(file)) continue;
        // A folder's own "change" only says that something in it moved, which has its own event.
        if (type === "change" && (await isFolder(join(root, file)))) continue;
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  #read(path: string): Promise<string> {
    const at = this.begin();
    const started = this.#o.clock.now();
    const git = this.#o.git;
    const hash = git.hashTree ? git.hashTree(path) : git.liveTree(path);
    const result = hash.then(
      (tree) => {
        const f = this.#folders.get(path);
        const now = this.#o.clock.now();
        if (f) f.restUntil = now + (now - started) * REST_FACTOR;
        this.learned(path, tree, at);
        return tree;
      },
      (err: unknown) => {
        this.#unreadable(path, at);
        throw err;
      },
    );
    const read: Read = { done: result.then(noop, noop), next: null };
    read.done = read.done.then(() => {
      if (read.next) return;
      this.#reads.delete(path);
      // An edit came in while it ran.
      if (this.known(path).behind) this.#listener.edited(path);
    });
    this.#reads.set(path, read);
    return result;
  }

  /** The files can't be read: their tree isn't known until something changes there. */
  #unreadable(path: string, at: number): void {
    const f = this.#folders.get(path);
    if (!f || at < f.readAt) return;
    const known = f.tree !== null;
    f.tree = null;
    f.readAt = at;
    f.failed = true;
    if (known) this.#listener.changed(path);
  }
}

const noop = () => {};

async function isFolder(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isDirectory() ?? false;
}

/**
 * The engine's Git port, with `trees` told of every read of a checkout, so a turn's end snapshot is
 * its live tree at once, and with a folder let go of before it's removed.
 */
export function watchedGitPort(inner: GitPort, trees: LiveTrees): GitPort {
  const told = async <T>(path: string, read: () => Promise<T>, treeOf: (r: T) => string) => {
    const at = trees.begin();
    const r = await read();
    trees.learned(path, treeOf(r), at);
    return r;
  };
  return {
    ...inner,
    liveTree: (path) =>
      told(
        path,
        () => inner.liveTree(path),
        (tree) => tree,
      ),
    snapshot: (path, scope, o) =>
      told(
        path,
        () => inner.snapshot(path, scope, o),
        (s) => s.tree,
      ),
    removeWorktree: (o) => trees.leaving(o.path, () => inner.removeWorktree(o)),
  };
}
