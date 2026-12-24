// Topic subscriptions (protocol.md §3): reference-counted per topic, opened with the last watermark
// on every (re)connect, ordered deltas by `n`, and a fresh snapshot on a gap or a `sub.resnapshot`.
import { EngineNotice, type TopicRef } from "@mythra/protocol";
import type { Connection, Outcome } from "./connection.ts";
import { type NormalizedSnapshot, normalizeSnapshot, parseOp, topicKey } from "./normalize.ts";
import type { ItemPages } from "./paging.ts";
import type { Store, TopicPhase, Tx } from "./store.ts";
import { type ClientLogger, type Lenient, type OnceLog, tolerantParse } from "./tolerant.ts";

export interface TopicSubscription {
  /** The topic key; also the key of its status in `state.topics`. */
  readonly key: string;
  /** Drops this consumer's reference. Safe to call more than once. */
  unsubscribe(): void;
}

interface Sub {
  key: string;
  ref: TopicRef;
  refs: number;
  /** The engine's id for the current connection's subscription; null while (re)opening. */
  subId: string | null;
  watermark: string | null;
  /** The last applied batch `n`; null accepts any next `n` (after an engine resnapshot). */
  lastN: number | null;
  /** Bumped per open, so a late answer to an older open is ignored. */
  openToken: number;
  /** Open without `since` (after a gap). */
  forceSnapshot: boolean;
  /** The engine closed it (`sub.closed`); not reopened on reconnect. */
  engineClosed: boolean;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

interface DeltaBatchLike {
  subId: string;
  n: number;
  watermark: string;
  ops: unknown[];
}

export interface SubscriptionTimings {
  /** How long a topic stays open after its last consumer leaves. */
  graceMs: number;
  /** Runs `apply` once, soon: when the deltas waiting by then are applied. */
  schedule: (apply: () => void) => void;
}

const noop = () => {};

export class Subscriptions {
  private readonly byKey = new Map<string, Sub>();
  private readonly bySubId = new Map<string, Sub>();
  /** Deltas received and not applied yet, in order. */
  private waiting: DeltaBatchLike[] = [];

  /** Set right after both are made: they need each other. */
  pages: Pick<ItemPages, "isUnloaded"> | null = null;

  private readonly conn: Connection;
  private readonly store: Store;
  private readonly log: OnceLog;
  private readonly logger: ClientLogger;
  private readonly timings: SubscriptionTimings;

  constructor(
    conn: Connection,
    store: Store,
    log: OnceLog,
    logger: ClientLogger,
    timings: SubscriptionTimings,
  ) {
    this.conn = conn;
    this.store = store;
    this.log = log;
    this.logger = logger;
    this.timings = timings;
  }

  has(key: string): boolean {
    return this.byKey.has(key);
  }

  acquire(ref: TopicRef): TopicSubscription {
    const key = topicKey(ref);
    let sub = this.byKey.get(key);
    if (sub) {
      sub.refs++;
      if (sub.closeTimer) clearTimeout(sub.closeTimer);
      sub.closeTimer = null;
    } else {
      sub = {
        key,
        ref,
        refs: 1,
        subId: null,
        watermark: null,
        lastN: null,
        openToken: 0,
        forceSnapshot: false,
        engineClosed: false,
        closeTimer: null,
      };
      this.byKey.set(key, sub);
      this.setPhase(sub, "opening");
      if (this.conn.current.phase === "ready") this.open(sub);
    }
    const held = sub;
    let released = false;
    return {
      key,
      unsubscribe: () => {
        if (released) return;
        released = true;
        this.release(held);
      },
    };
  }

  onReady(): void {
    for (const sub of this.byKey.values()) {
      if (!sub.engineClosed) this.open(sub);
    }
  }

  onDisconnected(): void {
    this.flush();
    this.bySubId.clear();
    this.store.update((tx) => {
      for (const sub of this.byKey.values()) {
        sub.subId = null;
        sub.openToken++;
        if (sub.engineClosed) continue;
        // Without a snapshot there's no last known state to show: it's still opening.
        tx.setTopic(sub.key, { ref: sub.ref, phase: sub.watermark ? "stale" : "opening" });
      }
    });
  }

  onNotification(method: string, params: unknown): void {
    if (method === "sub.delta") {
      this.waiting.push(params as DeltaBatchLike);
      if (this.waiting.length === 1) this.timings.schedule(() => this.flush());
      return;
    }
    this.flush(); // whatever arrived first is applied first
    switch (method) {
      case "sub.resnapshot":
        this.onResnapshot(params as { subId?: unknown; snapshot?: unknown; watermark?: unknown });
        break;
      case "sub.closed":
        this.onClosed(params as { subId?: unknown; reason?: unknown });
        break;
      case "engine.notice": {
        const p = tolerantParse<Lenient<EngineNotice>>(EngineNotice, params, "notice", this.log);
        if (p.ok) this.store.update((tx) => tx.setNotice(p.value));
        break;
      }
      default:
        this.log.warnOnce(`notify|${method}`, `mythra client: ignoring notification ${method}`);
    }
  }

  private release(sub: Sub): void {
    sub.refs--;
    if (sub.refs > 0) return;
    const { graceMs } = this.timings;
    if (graceMs <= 0) {
      this.dispose(sub);
      return;
    }
    sub.closeTimer = setTimeout(() => this.dispose(sub), graceMs);
  }

  private dispose(sub: Sub): void {
    if (sub.refs > 0 || this.byKey.get(sub.key) !== sub) return;
    sub.closeTimer = null;
    sub.openToken++;
    this.byKey.delete(sub.key);
    if (sub.subId) {
      this.bySubId.delete(sub.subId);
      this.conn.send("sub.close", { subId: sub.subId }, noop);
    }
    this.store.update((tx) => {
      tx.releaseAll(sub.key);
      tx.setTopic(sub.key, null);
      const params = sub.ref as { threadId?: string; outputId?: string };
      if (sub.ref.topic === "thread") tx.setPaging(String(params.threadId), null);
      if (sub.ref.topic === "output") tx.setOutput(String(params.outputId), null);
    });
  }

  private open(sub: Sub): void {
    const token = ++sub.openToken;
    const since = sub.watermark && !sub.forceSnapshot ? { since: sub.watermark } : {};
    this.conn.send("sub.open", { topic: sub.ref, ...since }, (o) => this.onOpened(sub, token, o));
  }

  private onOpened(sub: Sub, token: number, o: Outcome): void {
    const current = token === sub.openToken && this.byKey.get(sub.key) === sub;
    const r = (o.ok ? o.result : null) as {
      subId?: unknown;
      mode?: unknown;
      snapshot?: unknown;
      deltas?: unknown;
      watermark?: unknown;
    } | null;
    if (!current) {
      if (r && typeof r.subId === "string") this.conn.send("sub.close", { subId: r.subId }, noop);
      return;
    }
    if (!o.ok) {
      // DISCONNECTED: onReady opens it again.
      if (o.error.code !== "DISCONNECTED") this.setPhase(sub, "error", o.error.code);
      return;
    }
    if (!r || typeof r.subId !== "string" || typeof r.watermark !== "string") {
      this.logger.warn("mythra client: unreadable sub.open result", r);
      this.setPhase(sub, "error", "BAD_RESPONSE");
      return;
    }
    const subId = r.subId;
    const watermark = r.watermark;
    // Validate the entire catch-up before appending any text. A missing, duplicated
    // or misplaced batch invalidates the baseline for all the following batches.
    if (
      r.mode === "catchUp" &&
      (sub.forceSnapshot ||
        !sub.watermark ||
        !Array.isArray(r.deltas) ||
        r.deltas.some((b, i) => b?.subId !== subId || b.n !== i + 1 || !Array.isArray(b.ops)))
    ) {
      this.conn.send("sub.close", { subId }, noop);
      if (sub.forceSnapshot) this.setPhase(sub, "error", "BAD_RESPONSE");
      else this.resnapshot(sub);
      return;
    }
    let ok = true;
    let lastN = 0;
    this.store.update((tx) => {
      if (r.mode === "catchUp" && Array.isArray(r.deltas)) {
        for (const batch of r.deltas as DeltaBatchLike[]) {
          this.applyOps(tx, sub, batch.ops);
          lastN = batch.n;
        }
      } else {
        ok = this.applySnapshot(tx, sub, r.snapshot);
      }
      tx.setTopic(sub.key, ok ? { ref: sub.ref, phase: "live" } : errorStatus(sub));
    });
    if (!ok) {
      // Keep the last good data; the topic shows `error` until the next reconnect or resubscribe.
      this.conn.send("sub.close", { subId }, noop);
      return;
    }
    sub.subId = subId;
    this.bySubId.set(subId, sub);
    sub.forceSnapshot = false;
    sub.watermark = watermark;
    sub.lastN = lastN;
  }

  /** Applies the waiting deltas as one change of the store. */
  flush(): void {
    if (!this.waiting.length) return;
    const waiting = this.waiting;
    this.waiting = [];
    const applied = new Map<Sub, DeltaBatchLike>();
    const gaps = new Set<Sub>();
    this.store.update((tx) => {
      for (const batch of waiting) {
        const sub = typeof batch?.subId === "string" ? this.bySubId.get(batch.subId) : undefined;
        if (!sub || typeof batch.n !== "number" || !Array.isArray(batch.ops)) continue;
        const lastN = applied.get(sub)?.n ?? sub.lastN;
        if (gaps.has(sub) || (lastN !== null && batch.n <= lastN)) continue; // already applied
        if (lastN !== null && batch.n !== lastN + 1) {
          this.logger.warn(
            `mythra client: delta gap on ${sub.key} (expected ${lastN + 1}, got ${batch.n}); resnapshotting`,
          );
          gaps.add(sub);
          continue;
        }
        this.applyOps(tx, sub, batch.ops);
        applied.set(sub, batch);
      }
    });
    for (const [sub, batch] of applied) {
      sub.lastN = batch.n;
      if (typeof batch.watermark === "string") sub.watermark = batch.watermark;
    }
    for (const sub of gaps) this.resnapshot(sub);
  }

  /** Our own resnapshot after a gap: drop this engine subscription and open a fresh snapshot. */
  private resnapshot(sub: Sub): void {
    if (sub.subId) {
      this.bySubId.delete(sub.subId);
      this.conn.send("sub.close", { subId: sub.subId }, noop);
    }
    sub.subId = null;
    sub.forceSnapshot = true;
    this.setPhase(sub, "stale");
    this.open(sub);
  }

  private onResnapshot(p: { subId?: unknown; snapshot?: unknown; watermark?: unknown }): void {
    const sub = typeof p?.subId === "string" ? this.bySubId.get(p.subId) : undefined;
    if (!sub) return;
    let ok = true;
    this.store.update((tx) => {
      ok = this.applySnapshot(tx, sub, p.snapshot);
      tx.setTopic(sub.key, ok ? { ref: sub.ref, phase: "live" } : errorStatus(sub));
    });
    if (!ok) return;
    if (typeof p.watermark === "string") sub.watermark = p.watermark;
    sub.lastN = null;
  }

  private onClosed(p: { subId?: unknown; reason?: unknown }): void {
    const sub = typeof p?.subId === "string" ? this.bySubId.get(p.subId) : undefined;
    if (!sub) return;
    this.bySubId.delete(sub.subId as string);
    sub.subId = null;
    sub.engineClosed = true;
    this.store.update((tx) => {
      tx.releaseAll(sub.key);
      if (sub.ref.topic === "thread") tx.setPaging(String(sub.ref.threadId), null);
      tx.setTopic(sub.key, { ref: sub.ref, phase: "closed", reason: String(p.reason) });
    });
  }

  private applySnapshot(tx: Tx, sub: Sub, raw: unknown): boolean {
    const n: NormalizedSnapshot | null = normalizeSnapshot(sub.ref, raw, this.log, (issues) =>
      this.logger.warn(`mythra client: unreadable snapshot for ${sub.key}`, issues),
    );
    if (!n) return false;
    tx.replaceHolder(sub.key, n.entries);
    if (n.paging)
      tx.setPaging(n.paging.threadId, { hasMore: n.paging.hasMore, loadingOlder: false });
    if (n.output) tx.setOutput(n.output.outputId, n.output.buffer);
    return true;
  }

  private applyOps(tx: Tx, sub: Sub, ops: unknown): void {
    if (!Array.isArray(ops)) return;
    const warn = (m: string, d?: unknown) => this.logger.warn(m, d);
    for (const raw of ops) {
      const op = parseOp(raw, this.log, warn);
      if (!op) continue;
      if (op.op !== "text" && op.op !== "output" && op.type === "item") {
        // An item from before the pages that are loaded waits for its own.
        const threadId = String((sub.ref as { threadId?: string }).threadId);
        const value = op.op === "upsert" ? op.value : null;
        if (!tx.get("item", op.id) && this.pages?.isUnloaded(threadId, op.id, value)) continue;
      }
      if (op.op === "upsert") tx.upsert(sub.key, op.type, op.id, op.value);
      else if (op.op === "remove") tx.release(sub.key, op.type, op.id);
      else if (op.op === "text") tx.appendText(op.itemId, op.append);
      else tx.appendOutput(op.outputId, op.offset, op.data);
    }
  }

  private setPhase(sub: Sub, phase: TopicPhase, reason?: string): void {
    this.store.update((tx) =>
      tx.setTopic(sub.key, { ref: sub.ref, phase, ...(reason ? { reason } : {}) }),
    );
  }
}

function errorStatus(sub: Sub) {
  return { ref: sub.ref, phase: "error" as const, reason: "unreadable snapshot" };
}
