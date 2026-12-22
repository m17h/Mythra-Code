// The files a thread's replies mention, as the engine found them (`files.locate`). A finished message
// asks once: everything the replies on screen want goes in one query, and the answer is kept per
// message, so an old reply doesn't change when a later one makes the file it named.
import type { MythraClient } from "@mythra/client";
import { FILE_LOCATE_LIMITS, type LocatedFile, type ThreadId } from "@mythra/protocol";

const key = (itemId: string, path: string) => `${itemId}\n${path}`;

export class ThreadFiles {
  /** Null: the engine didn't find it. */
  readonly #known = new Map<string, LocatedFile | null>();
  /** Asked for and not answered yet: the messages that want each path. */
  #next = new Map<string, Set<string>>();
  readonly #asked = new Set<string>();
  readonly #listeners = new Set<() => void>();
  readonly #locate: (paths: string[]) => Promise<readonly LocatedFile[]>;

  constructor(locate: (paths: string[]) => Promise<readonly LocatedFile[]>) {
    this.#locate = locate;
  }

  subscribe = (l: () => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };

  get(itemId: string, path: string): LocatedFile | null {
    return this.#known.get(key(itemId, path)) ?? null;
  }

  want(itemId: string, path: string): void {
    const k = key(itemId, path);
    if (this.#known.has(k) || this.#asked.has(k)) return;
    this.#asked.add(k);
    if (this.#next.size === 0) queueMicrotask(() => this.#ask());
    const items = this.#next.get(path) ?? new Set();
    this.#next.set(path, items.add(itemId));
  }

  #ask(): void {
    const all = [...this.#next];
    this.#next = new Map();
    for (let at = 0; at < all.length; at += FILE_LOCATE_LIMITS.paths) {
      void this.#answer(all.slice(at, at + FILE_LOCATE_LIMITS.paths));
    }
  }

  async #answer(wanted: [string, Set<string>][]): Promise<void> {
    // Without an answer (the engine is gone, say) nothing is a link, and the reply asks again the
    // next time it's drawn.
    const files = await this.#locate(wanted.map(([path]) => path)).catch(() => null);
    const byPath = new Map(files?.map((f) => [f.path, f]));
    for (const [path, items] of wanted) {
      for (const itemId of items) {
        const k = key(itemId, path);
        this.#asked.delete(k);
        if (files) this.#known.set(k, byPath.get(path) ?? null);
      }
    }
    for (const l of this.#listeners) l();
  }
}

const kept = new WeakMap<MythraClient, Map<string, ThreadFiles>>();

/** One per thread, for as long as the client lives: rows come and go as they scroll. */
export function threadFiles(client: MythraClient, threadId: string): ThreadFiles {
  const threads = kept.get(client) ?? new Map<string, ThreadFiles>();
  kept.set(client, threads);
  let files = threads.get(threadId);
  if (!files) {
    files = new ThreadFiles(async (paths) => {
      const r = await client.call("files.locate", { threadId: threadId as ThreadId, paths });
      return r.files as readonly LocatedFile[];
    });
    threads.set(threadId, files);
  }
  return files;
}
