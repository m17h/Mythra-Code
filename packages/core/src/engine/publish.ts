// The publish bus (protocol.md §3): committed changes fan out to subscriptions by topic. Each
// subscription has a bounded queue; when it overflows, its deltas are dropped and it gets a fresh
// snapshot instead (`resnapshot`, reason `overflow`). Deltas are filtered by change sequence, so a
// snapshot and the deltas after it never overlap or leave a gap. The WebSocket server (M1.5) drains
// the queues; nothing here waits on a client.
import {
  type DeltaOpInput,
  isOpAllowedForTopic,
  type TopicName,
  type TopicRef,
  WIRE_LIMITS,
} from "@mythra/protocol";
import type { Routes } from "./tx.ts";

export interface PublishedRoute {
  seq: number;
  watermark: string;
  op: DeltaOpInput;
  routes: Routes;
}

export type SubItem =
  | { kind: "delta"; watermark: string; ops: DeltaOpInput[] }
  | {
      kind: "resnapshot";
      reason: "overflow" | "scopeChanged";
      snapshot: unknown;
      watermark: string;
    }
  | { kind: "closed"; reason: "notFound" };

/** A child task's parent and child threads, which an `agents` subscription hears. */
const threadsOf = (task: unknown) => {
  const t = task as { parentThreadId?: unknown; childThreadId?: unknown };
  return [String(t.parentThreadId), String(t.childThreadId)];
};

export interface SubscriptionSink {
  /** Items are waiting: call `take()`. Called on each empty → non-empty edge, never re-entrantly. */
  wake(): void;
}

export interface Subscription {
  readonly id: string;
  readonly ref: TopicRef;
  /** Everything queued since the last call, in order. */
  take(): SubItem[];
  close(): void;
}

export interface TopicSnapshotRead {
  snapshot: unknown;
  seq: number;
  watermark: string;
  /** The route keys this subscription listens on (a thread also hears its checkout). */
  interest: string[];
}

export type SnapshotReader = (ref: TopicRef) => Promise<TopicSnapshotRead>;

interface Batch {
  seq: number;
  watermark: string;
  ops: PublishedRoute[];
}

let nextSubId = 1;

class Sub implements Subscription {
  readonly id = `sub-${nextSubId++}`;
  readonly ref: TopicRef;
  readonly #bus: PublishBus;
  readonly #sink: SubscriptionSink;
  interest = new Set<string>();
  /** Deliver only changes after this sequence; null while a snapshot is being read. */
  afterSeq: number | null = null;
  #queue: SubItem[] = [];
  #bytes = 0;
  #buffer: Batch[] = [];
  closed = false;

  constructor(bus: PublishBus, ref: TopicRef, sink: SubscriptionSink) {
    this.#bus = bus;
    this.ref = ref;
    this.#sink = sink;
  }

  take(): SubItem[] {
    const items = this.#queue;
    this.#queue = [];
    this.#bytes = 0;
    return items;
  }

  close(): void {
    this.closed = true;
    this.#bus.remove(this);
  }

  /** Applies a fresh snapshot: earlier buffered changes are dropped, later ones replayed. */
  settle(read: TopicSnapshotRead, push?: SubItem): void {
    this.interest = new Set(read.interest);
    this.afterSeq = read.seq;
    if (push) this.#push(push);
    const buffered = this.#buffer;
    this.#buffer = [];
    for (const b of buffered) this.offer(b);
  }

  offer(batch: Batch): void {
    if (this.closed) return;
    if (this.afterSeq === null) {
      this.#buffer.push(batch);
      return;
    }
    if (this.#outOfScope(batch)) {
      this.#reread("scopeChanged");
      return;
    }
    const ops: DeltaOpInput[] = [];
    let watermark = "";
    for (const c of batch.ops) {
      if (c.seq <= this.afterSeq) continue;
      if (!c.routes.some((r) => this.interest.has(r))) continue;
      if (!isOpAllowedForTopic(this.ref.topic as TopicName, c.op)) continue;
      this.#track(c.op);
      ops.push(c.op);
      watermark = c.watermark;
    }
    if (ops.length === 0) return;
    this.#push({ kind: "delta", watermark, ops });
    if (this.#bytes > this.#bus.maxPendingBytes) this.#overflow();
  }

  /**
   * The `agents` topic follows its tasks' threads. A task whose parent or child thread it doesn't
   * hear yet (a new launch, a new parent) changes its scope: it reads a fresh snapshot, which brings
   * those threads and their route keys, rather than showing an agent without its thread.
   */
  #outOfScope(batch: Batch): boolean {
    if (this.ref.topic !== "agents" || this.afterSeq === null) return false;
    const after = this.afterSeq;
    return batch.ops.some(
      (c) =>
        c.seq > after &&
        c.op.op === "upsert" &&
        c.op.ref.type === "childTask" &&
        threadsOf(c.op.value).some((id) => !this.interest.has(`thread:${id}`)),
    );
  }

  /**
   * A thread's subscription follows its checkout as the thread moves between checkouts, and a
   * task's hears every attempt at it (their results are published on the thread).
   */
  #track(op: DeltaOpInput): void {
    const ref = this.ref as { topic: string; threadId?: string };
    if (op.op !== "upsert" || op.ref.type !== "thread") return;
    if (ref.topic === "task") this.interest.add(`thread:${op.ref.id}`);
    if (ref.topic !== "thread" || op.ref.id !== ref.threadId) return;
    const checkoutId = (op.value as { checkoutId?: string | null }).checkoutId;
    for (const k of [...this.interest]) if (k.startsWith("checkout:")) this.interest.delete(k);
    if (checkoutId) this.interest.add(`checkout:${checkoutId}`);
  }

  #push(item: SubItem): void {
    const wasEmpty = this.#queue.length === 0;
    this.#queue.push(item);
    if (item.kind === "delta") this.#bytes += JSON.stringify(item.ops).length;
    if (wasEmpty) this.#sink.wake();
  }

  #overflow(): void {
    this.#reread("overflow");
  }

  /** Drops what's queued and sends a fresh snapshot; changes meanwhile are buffered (settle). */
  #reread(reason: "overflow" | "scopeChanged"): void {
    this.#queue = [];
    this.#bytes = 0;
    this.afterSeq = null;
    this.#bus.read(this.ref).then(
      (read) => {
        if (!this.closed) {
          const { snapshot, watermark } = read;
          this.settle(read, { kind: "resnapshot", reason, snapshot, watermark });
        }
      },
      () => {
        if (this.closed) return;
        this.#push({ kind: "closed", reason: "notFound" });
        this.close();
      },
    );
  }
}

export class PublishBus {
  readonly read: SnapshotReader;
  readonly maxPendingBytes: number;
  readonly #subs = new Set<Sub>();
  /** Hears a subscription open or close, with what it's to. */
  topicsChanged: (ref: TopicRef) => void = () => {};

  constructor(read: SnapshotReader, opts: { maxPendingBytes?: number } = {}) {
    this.read = read;
    this.maxPendingBytes = opts.maxPendingBytes ?? WIRE_LIMITS.maxSubscriptionPending;
  }

  /**
   * Subscribes, then reads the snapshot: changes committed meanwhile are kept and delivered only
   * when they come after the snapshot's watermark.
   */
  async subscribe(
    ref: TopicRef,
    sink: SubscriptionSink,
  ): Promise<{ subscription: Subscription; snapshot: unknown; watermark: string }> {
    const sub = new Sub(this, ref, sink);
    this.#subs.add(sub);
    this.topicsChanged(ref);
    try {
      const read = await this.read(ref);
      sub.settle(read);
      return { subscription: sub, snapshot: read.snapshot, watermark: read.watermark };
    } catch (err) {
      sub.close();
      throw err;
    }
  }

  /** Called after each commit, with that transaction's changes in sequence order. */
  publish(changes: readonly PublishedRoute[]): void {
    const last = changes.at(-1);
    if (!last) return;
    const batch: Batch = { seq: last.seq, watermark: last.watermark, ops: [...changes] };
    for (const sub of this.#subs) sub.offer(batch);
  }

  remove(sub: Subscription): void {
    if (this.#subs.delete(sub as Sub)) this.topicsChanged(sub.ref);
  }

  /** What's subscribed to now, once per subscription. */
  topics(): TopicRef[] {
    return [...this.#subs].map((s) => s.ref);
  }

  get size(): number {
    return this.#subs.size;
  }
}
