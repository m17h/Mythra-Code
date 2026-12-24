// The normalized client store. State is immutable and replaced on every change, so it works with
// React's useSyncExternalStore: `getSnapshot` returns the same object until something changes, and
// each entity table keeps its identity unless that table changed (selectors memoize on it).
//
// Entities are held by "holders" (one per topic subscription). A topic's snapshot replaces what its
// holder holds; an entity leaves the store when no holder holds it any more.
import type { EngineNotice, EntityMap, EntityType, OutputInfo, TopicRef } from "@mythra/protocol";
import { ENTITY_SCHEMAS } from "@mythra/protocol";
import type { ConnectionStatus } from "./connection.ts";
import type { Lenient } from "./tolerant.ts";
import { dropUtf8Prefix, utf8Length } from "./utf8.ts";

export type EntityOf<K extends EntityType> = Lenient<EntityMap[K]>;
type Item = EntityOf<"item">;
type EntityTables = {
  readonly [K in Exclude<EntityType, "item">]: ReadonlyMap<string, EntityOf<K>>;
};

export interface OutputBuffer {
  info: Lenient<OutputInfo> | null;
  /** The retained tail of the output, starting at byte offset `tailOffset`. */
  tail: string;
  tailOffset: number;
  /**
   * The byte offset just after the tail. Offsets count UTF-8 bytes and `tail.length` counts UTF-16
   * units, so the two only agree for ASCII; place new output by this, never by `tail.length`.
   */
  endOffset: number;
}

export interface ItemPaging {
  /** Older items exist before the oldest one held. */
  hasMore: boolean;
  loadingOlder: boolean;
}

/** `opening` until the first snapshot; `stale` when the connection went after one (it's still held). */
export type TopicPhase = "opening" | "live" | "stale" | "closed" | "error";

export interface TopicStatus {
  ref: TopicRef;
  phase: TopicPhase;
  /** Set for `closed` (the engine's `sub.closed` reason) and `error`. */
  reason?: string;
}

export interface ClientState {
  connection: ConnectionStatus;
  entities: EntityTables;
  /**
   * Each thread's items, oldest first. They have no table by id like the other entities: it would
   * be copied for every bit of text that streams in, which a 10,000-item thread makes slow.
   */
  threadItems: ReadonlyMap<string, readonly Item[]>;
  outputs: ReadonlyMap<string, OutputBuffer>;
  /** Keyed by thread id. */
  itemPaging: ReadonlyMap<string, ItemPaging>;
  /** Keyed by topic key (see `topicKey`). */
  topics: ReadonlyMap<string, TopicStatus>;
  lastNotice: Lenient<EngineNotice> | null;
}

/** Entities without an `id` of their own that exist once per engine (protocol NOTES.md). */
const SINGLETONS: ReadonlySet<EntityType> = new Set([
  "engine",
  "settings",
  "usageSummary",
  "relayStatus",
  "usageHistoryStatus",
  "diskUsage",
  "githubStatus",
  "programUpdates",
]);
export const SINGLETON_ID = "_";

/** The store key of an entity, from its value (snapshots carry no refs). */
export function entityIdOf(type: EntityType, value: unknown): string {
  if (SINGLETONS.has(type)) return SINGLETON_ID;
  const v = value as Record<string, unknown>;
  if (type === "runConfig") return String(v.projectId);
  if (type === "draft") return String(v.threadId);
  // An extra account's windows (M3.38) are its own: `<provider>@<account>:<window>`, as the engine.
  if (type === "providerLimit") {
    const account = typeof v.account === "string" ? `@${v.account}` : "";
    return `${String(v.provider)}${account}:${String(v.window)}`;
  }
  if (type === "providerCredits") return String(v.provider);
  return String(v.id);
}

/** The store key of an entity, from a delta `ref`. */
export function entityIdOfRef(type: EntityType, refId: string): string {
  return SINGLETONS.has(type) ? SINGLETON_ID : refId;
}

/**
 * Where each item is in its thread's list, for the lists something was looked up in. A thread's
 * lists share one until its order changes: new text leaves every item where it is, and an item
 * added at the end is past the end of the older lists.
 */
const places = new WeakMap<readonly Item[], Map<string, number>>();

/** An item of a thread's list, by id. */
export function itemById(items: readonly Item[], id: string): Item | undefined {
  const at = places.get(items) ?? new Map(items.map((item, i) => [item.id, i]));
  places.set(items, at);
  return items[at.get(id) ?? -1];
}

const OUTPUT_TAIL_MAX = 256 * 1024;

export interface Entry {
  type: EntityType;
  id: string;
  value: unknown;
}

/** Mutations, batched into one new state by `Store.update`. */
export interface Tx {
  /** Makes `holder` hold exactly `entries`, dropping what it held before and nobody else holds. */
  replaceHolder(holder: string, entries: Entry[]): void;
  upsert(holder: string, type: EntityType, id: string, value: unknown): void;
  /** The entity left `holder`'s topic. */
  release(holder: string, type: EntityType, id: string): void;
  releaseAll(holder: string): void;
  appendText(itemId: string, text: string): void;
  appendOutput(outputId: string, offset: number, data: string): void;
  setOutput(outputId: string, buffer: OutputBuffer | null): void;
  setPaging(threadId: string, paging: ItemPaging | null): void;
  setTopic(key: string, status: TopicStatus | null): void;
  setConnection(status: ConnectionStatus): void;
  setNotice(notice: Lenient<EngineNotice>): void;
  get(type: EntityType, id: string): unknown;
}

const emptyTables = (): EntityTables =>
  Object.fromEntries(
    Object.keys(ENTITY_SCHEMAS)
      .filter((type) => type !== "item")
      .map((type) => [type, new Map()]),
  ) as never;

export class Store {
  private state: ClientState;
  private readonly listeners = new Set<() => void>();
  /** Every item of `threadItems`, by id. Changed in place, so it's never part of a state. */
  private readonly items = new Map<string, Item>();
  /** "type\u0000id" → holders. */
  private readonly holdersOf = new Map<string, Set<string>>();
  /** holder → "type\u0000id" keys. */
  private readonly heldBy = new Map<string, Set<string>>();

  constructor(connection: ConnectionStatus) {
    this.state = {
      connection,
      entities: emptyTables(),
      threadItems: new Map(),
      outputs: new Map(),
      itemPaging: new Map(),
      topics: new Map(),
      lastNotice: null,
    };
  }

  getSnapshot = (): ClientState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(fn: (tx: Tx) => void): void {
    const draft = new Draft(this.state, this.items, this.holdersOf, this.heldBy);
    fn(draft);
    const next = draft.finish();
    if (next === this.state) return;
    this.state = next;
    for (const l of [...this.listeners]) l();
  }
}

const keyOf = (type: EntityType, id: string) => `${type}\u0000${id}`;
const splitKey = (key: string) => key.split("\u0000") as [EntityType, string];

class Draft implements Tx {
  private readonly tables = new Map<EntityType, Map<string, unknown>>();
  /** The items this draft changed, as they were before it. */
  private readonly oldItems = new Map<string, Item | undefined>();
  private outputs: Map<string, OutputBuffer> | null = null;
  private paging: Map<string, ItemPaging> | null = null;
  private topics: Map<string, TopicStatus> | null = null;
  private connection: ConnectionStatus | null = null;
  private notice: Lenient<EngineNotice> | null = null;

  private readonly base: ClientState;
  private readonly items: Map<string, Item>;
  private readonly holdersOf: Map<string, Set<string>>;
  private readonly heldBy: Map<string, Set<string>>;

  constructor(
    base: ClientState,
    items: Map<string, Item>,
    holdersOf: Map<string, Set<string>>,
    heldBy: Map<string, Set<string>>,
  ) {
    this.base = base;
    this.items = items;
    this.holdersOf = holdersOf;
    this.heldBy = heldBy;
  }

  get(type: EntityType, id: string): unknown {
    if (type === "item") return this.items.get(id);
    return (this.tables.get(type) ?? this.base.entities[type]).get(id);
  }

  replaceHolder(holder: string, entries: Entry[]): void {
    const before = this.heldBy.get(holder) ?? new Set<string>();
    const now = new Set(entries.map((e) => keyOf(e.type, e.id)));
    for (const key of before) {
      if (!now.has(key)) this.releaseKey(holder, key);
    }
    for (const e of entries) this.upsert(holder, e.type, e.id, e.value);
  }

  upsert(holder: string, type: EntityType, id: string, value: unknown): void {
    const key = keyOf(type, id);
    const holders = this.holdersOf.get(key) ?? new Set<string>();
    this.holdersOf.set(key, holders);
    holders.add(holder);
    const held = this.heldBy.get(holder) ?? new Set<string>();
    this.heldBy.set(holder, held);
    held.add(key);
    if (this.get(type, id) !== value) this.put(type, id, value);
  }

  release(holder: string, type: EntityType, id: string): void {
    this.releaseKey(holder, keyOf(type, id));
  }

  releaseAll(holder: string): void {
    for (const key of [...(this.heldBy.get(holder) ?? [])]) this.releaseKey(holder, key);
    this.heldBy.delete(holder);
  }

  appendText(itemId: string, text: string): void {
    const item = this.get("item", itemId) as { text?: unknown } | undefined;
    if (!item || typeof item.text !== "string") return;
    this.put("item", itemId, { ...item, text: item.text + text });
  }

  appendOutput(outputId: string, offset: number, data: string): void {
    const buf = (this.outputs ?? this.base.outputs).get(outputId);
    if (!buf) return;
    const end = offset + utf8Length(data);
    let tail: string;
    let tailOffset = buf.tailOffset;
    if (offset > buf.endOffset) {
      // We missed a stretch (it can be paged with output.read): restart the tail here.
      tail = data;
      tailOffset = offset;
    } else if (end <= buf.endOffset) {
      return; // already held
    } else {
      tail = buf.tail + dropUtf8Prefix(data, buf.endOffset - offset);
    }
    if (tail.length > OUTPUT_TAIL_MAX) {
      let cut = tail.length - OUTPUT_TAIL_MAX;
      const c = tail.charCodeAt(cut);
      if (c >= 0xdc00 && c <= 0xdfff) cut++; // never keep half a surrogate pair
      tailOffset += utf8Length(tail.slice(0, cut));
      tail = tail.slice(cut);
    }
    this.setOutput(outputId, { ...buf, tail, tailOffset, endOffset: end });
  }

  setOutput(outputId: string, buffer: OutputBuffer | null): void {
    this.outputs ??= new Map(this.base.outputs);
    if (buffer) this.outputs.set(outputId, buffer);
    else this.outputs.delete(outputId);
  }

  setPaging(threadId: string, paging: ItemPaging | null): void {
    this.paging ??= new Map(this.base.itemPaging);
    if (paging) this.paging.set(threadId, paging);
    else this.paging.delete(threadId);
  }

  setTopic(key: string, status: TopicStatus | null): void {
    this.topics ??= new Map(this.base.topics);
    if (status) this.topics.set(key, status);
    else this.topics.delete(key);
  }

  setConnection(status: ConnectionStatus): void {
    this.connection = status;
  }

  setNotice(notice: Lenient<EngineNotice>): void {
    this.notice = notice;
  }

  finish(): ClientState {
    if (
      this.tables.size === 0 &&
      this.oldItems.size === 0 &&
      !this.outputs &&
      !this.paging &&
      !this.topics &&
      !this.connection &&
      !this.notice
    ) {
      return this.base;
    }
    const entities = { ...this.base.entities } as Record<EntityType, ReadonlyMap<string, unknown>>;
    for (const [type, table] of this.tables) entities[type] = table;
    return {
      connection: this.connection ?? this.base.connection,
      entities: entities as EntityTables,
      threadItems: this.orderItems(),
      outputs: this.outputs ?? this.base.outputs,
      itemPaging: this.paging ?? this.base.itemPaging,
      topics: this.topics ?? this.base.topics,
      lastNotice: this.notice ?? this.base.lastNotice,
    };
  }

  private releaseKey(holder: string, key: string): void {
    this.heldBy.get(holder)?.delete(key);
    const holders = this.holdersOf.get(key);
    holders?.delete(holder);
    if (holders && holders.size > 0) return;
    this.holdersOf.delete(key);
    const [type, id] = splitKey(key);
    if (this.get(type, id) !== undefined) this.put(type, id, undefined);
  }

  /** Sets an entity, or deletes it. */
  private put(type: EntityType, id: string, value: unknown): void {
    if (type === "item" && !this.oldItems.has(id)) this.oldItems.set(id, this.items.get(id));
    const table = type === "item" ? this.items : this.copyOf(type);
    if (value === undefined) table.delete(id);
    else (table as Map<string, unknown>).set(id, value);
  }

  /** The draft's own copy of a table, made on the first write to it. */
  private copyOf(type: keyof EntityTables): Map<string, unknown> {
    const copy = this.tables.get(type) ?? new Map<string, unknown>(this.base.entities[type]);
    this.tables.set(type, copy);
    return copy;
  }

  /**
   * The changed threads' items in order again. New text takes its item's old place and a new item
   * goes at the end, so streaming into a long thread sorts nothing; other changes sort that thread.
   */
  private orderItems(): ClientState["threadItems"] {
    if (!this.oldItems.size) return this.base.threadItems;
    const lists = new Map<string, Item[]>();
    const unsorted = new Set<string>();
    for (const [id, old] of this.oldItems) {
      const now = this.items.get(id);
      const threadId = (now ?? old)?.threadId;
      if (old === now || threadId === undefined) continue;
      const list = lists.get(threadId) ?? [...(this.base.threadItems.get(threadId) ?? [])];
      lists.set(threadId, list);
      if (old && now?.seq === old.seq) list[list.lastIndexOf(old)] = now;
      else if (!old && now && now.seq > (list.at(-1)?.seq ?? -1)) list.push(now);
      else unsorted.add(threadId);
    }
    const next = new Map(this.base.threadItems);
    for (const [threadId, list] of lists) {
      next.set(threadId, list);
      const old = this.base.threadItems.get(threadId) ?? [];
      const at = places.get(old);
      if (!at) continue;
      list.slice(old.length).forEach((item, i) => void at.set(item.id, old.length + i));
      places.set(list, at);
    }
    for (const threadId of unsorted) {
      const list = [...this.items.values()].filter((i) => i.threadId === threadId);
      list.sort((a, b) => a.seq - b.seq);
      if (list.length) next.set(threadId, list);
      else next.delete(threadId);
    }
    return next;
  }
}
