// A long thread is held in part. Its snapshot brings the latest items; older pages come when asked
// for, right before the oldest item held, and can be dropped again to be fetched another time. What's
// held of a thread is always one unbroken stretch up to its newest item: a change to an older item
// is left out while there are older ones to load, for its page brings it.
import { ThreadId } from "@mythra/protocol";
import type { CallArgs, CallResult } from "./calls.ts";
import { CallError } from "./errors.ts";
import { topicKey } from "./normalize.ts";
import { entityIdOf, type ItemPaging, type Store } from "./store.ts";

/** As many as the snapshot has (protocol.md §3.4). */
const KEEP_ITEMS = 100;
const KEEP_TURNS = 20;
/** The most one `thread.items` returns. */
const MOST_ITEMS = 200;
/** A turn in one of these always stays, as in the snapshot. */
const LIVE: ReadonlySet<string> = new Set([
  "queued",
  "starting",
  "running",
  "stopping",
  "unresolved",
]);

export class ItemPages {
  private readonly store: Store;
  private readonly fetch: (args: CallArgs<"thread.items">) => Promise<CallResult<"thread.items">>;
  private readonly isOpen: (topic: string) => boolean;
  /** Per page on its way: the older items that changed (or went: null) since it was asked for. */
  private readonly changed = new WeakMap<ItemPaging, Map<string, unknown>>();
  /** How many `keep` a thread's items, by thread. */
  private readonly keepers = new Map<string, number>();

  constructor(
    store: Store,
    fetch: (args: CallArgs<"thread.items">) => Promise<CallResult<"thread.items">>,
    isOpen: (topic: string) => boolean,
  ) {
    this.store = store;
    this.fetch = fetch;
    this.isOpen = isOpen;
  }

  /** One page, or with `downTo` as many as it takes to hold the item at that `seq`, at once. */
  async loadOlder(threadId: string, limit = 100, downTo?: number): Promise<void> {
    const { store } = this;
    const holder = holderOf(threadId);
    if (!this.isOpen(holder)) {
      throw new CallError("NOT_SUBSCRIBED", `subscribe to thread ${threadId} before paging it`);
    }
    const state = store.getSnapshot();
    const paging = state.itemPaging.get(threadId);
    if (!paging?.hasMore || paging.loadingOlder) return;
    const oldest = state.threadItems.get(threadId)?.[0]?.seq;
    // A resnapshot, a trim, or closing and reopening the topic replaces the paging object. A late
    // result from before that must never fill holes in what's held now.
    const pending = { ...paging, loadingOlder: true };
    const changed = new Map<string, unknown>();
    this.changed.set(pending, changed);
    store.update((tx) => tx.setPaging(threadId, pending));
    const current = () => store.getSnapshot().itemPaging.get(threadId) === pending;
    try {
      const read = (before: number | undefined, limit: number) =>
        this.fetch({ threadId, ...(before === undefined ? {} : { beforeSeq: before }), limit });
      let page = await read(oldest, downTo === undefined ? limit : MOST_ITEMS);
      const pages = [page];
      while (downTo !== undefined && page.hasMore && current()) {
        const first = page.items[0]?.seq;
        if (first === undefined || first <= downTo) break;
        page = await read(first, MOST_ITEMS);
        pages.push(page);
      }
      store.update((tx) => {
        if (!current()) return;
        for (const item of pages.flatMap((p) => p.items)) {
          if (item.threadId !== threadId || tx.get("item", item.id)) continue;
          const now = changed.has(item.id) ? changed.get(item.id) : item;
          if (now) tx.upsert(holder, "item", entityIdOf("item", item), now);
        }
        // How older turns ended and which model ran them: the snapshot has only the latest ones.
        for (const turn of pages.flatMap((p) => p.turns ?? [])) {
          if (turn.threadId !== threadId || tx.get("turn", turn.id)) continue;
          tx.upsert(holder, "turn", entityIdOf("turn", turn), turn);
        }
        tx.setPaging(threadId, { hasMore: page.hasMore, loadingOlder: false });
      });
    } catch (err) {
      store.update((tx) => {
        if (current()) tx.setPaging(threadId, paging);
      });
      throw err;
    }
  }

  /**
   * Whether a changed item (`value`, or null for one that went) belongs to a page that isn't loaded.
   * One on its way may have been read before the change, so it's remembered for that one.
   */
  isUnloaded(threadId: string, id: string, value: unknown): boolean {
    const state = this.store.getSnapshot();
    const paging = state.itemPaging.get(threadId);
    const oldest = state.threadItems.get(threadId)?.[0]?.seq;
    if (!paging?.hasMore || oldest === undefined) return false;
    if (value && !((value as { seq: number }).seq < oldest)) return false;
    this.changed.get(paging)?.set(id, value);
    return true;
  }

  trim(threadId: string, keep = KEEP_ITEMS): void {
    const state = this.store.getSnapshot();
    const items = state.threadItems.get(threadId) ?? [];
    const paging = state.itemPaging.get(threadId);
    if (!paging || this.keepers.has(threadId) || items.length <= keep * 2) return;
    const holder = holderOf(threadId);
    const cut = items.length - keep;
    const turns = [...state.entities.turn.values()].filter((t) => t.threadId === threadId);
    const used = new Set<unknown>(items.slice(cut).map((i) => i.turnId));
    const ended = turns.filter((t) => !LIVE.has(t.status)).sort((a, b) => b.seq - a.seq);
    this.store.update((tx) => {
      for (const item of items.slice(0, cut)) tx.release(holder, "item", item.id);
      for (const turn of ended.slice(KEEP_TURNS)) {
        if (!used.has(turn.id)) tx.release(holder, "turn", turn.id);
      }
      tx.setPaging(threadId, { hasMore: true, loadingOlder: false });
    });
  }

  keep(threadId: string): () => void {
    this.keepers.set(threadId, (this.keepers.get(threadId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.keepers.get(threadId) ?? 1) - 1;
      if (left > 0) this.keepers.set(threadId, left);
      else this.keepers.delete(threadId);
    };
  }
}

const holderOf = (threadId: string) =>
  topicKey({ topic: "thread", threadId: ThreadId.parse(threadId) });
