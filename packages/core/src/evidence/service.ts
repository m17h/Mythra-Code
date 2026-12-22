// Keeps what the engine says about results true (lifecycle.md §9.3 and §9.4; M4.1, M4.2):
// - it writes the verdicts a finished run or a new Receipt gives, for every task, open or not;
// - while a client has a thread or a task open, it watches that attempt's files and publishes each
//   result whose freshness changed.
// It hears every commit and works on the global lane, where take-backs and removals happen too, so
// it never publishes an older state over a newer one. It never waits for Git there.
import {
  type CheckRun,
  type CriterionEvaluation,
  type DeltaOpInput,
  type Freshness,
  type Receipt,
  type Thread,
  verdictOf,
} from "@mythra/protocol";
import { settleVerdicts } from "../criteria/settle.ts";
import type { EngineCore } from "../engine/core.ts";
import { Halted } from "../engine/support.ts";
import { type Routes, Tx } from "../engine/tx.ts";
import { type Evidence, readEvidence, theseThreads, threadsNamed } from "./read.ts";

/** Files are followed this long after their last client left, so coming back finds them known. */
const LINGER_MS = 60_000;

/** A thread somebody has open, or had a moment ago. */
interface Followed {
  taskId: string;
  checkoutId: string | null;
  /** The folder to watch; null without one (no checkout yet, or it was removed). */
  path: string | null;
  /** The freshness each result was last published with. One that isn't here was sent as unknown. */
  told: Map<string, string>;
  /** Its results at the last look: some aren't stale, all are, or there are none. */
  results: "open" | "stale" | "none";
  /** When its last client left, on the clock. */
  leftAt: number | null;
}

interface Result {
  id: string;
  freshness?: Freshness | undefined;
  /** `base`: a run about the files the task started from (M4.4), which no change here can touch. */
  target?: CheckRun["target"];
}

type Upsert = Extract<DeltaOpInput, { op: "upsert" }>;

const UNKNOWN = JSON.stringify({ state: "unknown" } satisfies Freshness);

export class EvidenceService {
  readonly #core: EngineCore;
  readonly #followed = new Map<string, Followed>();
  /** Threads with a running turn, and the checkout their agent may be writing. */
  readonly #writing = new Map<string, string | null>();
  /** This service's own transactions: what they publish isn't news to it. */
  readonly #own = new WeakSet<Tx>();
  /** Still to do, in this order: whom to follow, whose verdicts to settle, whose results to look at. */
  #follow = false;
  #settleAll = false;
  readonly #settle = new Set<string>();
  readonly #look = new Set<string>();
  #running: Promise<void> | null = null;
  #lingering: (() => void) | null = null;
  #closed = false;

  constructor(core: EngineCore) {
    this.#core = core;
    core.committed.add((tx) => this.#heard(tx));
    core.bus.topicsChanged = (ref) => {
      if (ref.topic !== "thread" && ref.topic !== "task") return;
      this.#follow = true;
      this.#wake();
    };
    core.trees.listen({
      edited: (path) => this.#refresh(path),
      changed: (path) => {
        this.#lookAt((f) => f.path === path);
        this.#wake();
      },
    });
  }

  /** After recovery: writes the verdicts a crash left unwritten. */
  start(): void {
    this.#settleAll = true;
    this.#follow = true;
    this.#wake();
  }

  /** Resolves when everything asked for so far is done, reads of files included. */
  async idle(): Promise<void> {
    do {
      await this.#running;
      await this.#core.trees.idle();
    } while (this.#running);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#lingering?.();
    await this.#running;
    await this.#core.trees.close();
  }

  // ── What happened ───────────────────────────────────────────────────────────────────────────

  #heard(tx: Tx): void {
    const own = this.#own.has(tx);
    tx.changes.forEach((op, i) => {
      if (op.op === "upsert") this.#note(op, tx.routes[i] ?? [], own);
    });
    this.#wake();
  }

  #note(op: Upsert, routes: Routes, own: boolean): void {
    switch (op.ref.type) {
      case "checkRun": {
        const r = op.value as CheckRun;
        if (r.status !== "passed" && r.status !== "failed") break;
        // Every attempt hears of a run on the base, whichever of them made it (M4.4).
        for (const to of routes) {
          const [topic, id] = to.split(":");
          if (topic === "thread" && id) this.#resultWritten(id, r);
        }
        break;
      }
      case "receipt": {
        const r = op.value as Receipt;
        this.#resultWritten(r.threadId, r);
        break;
      }
      case "criterionEvaluation": {
        const e = op.value as CriterionEvaluation;
        this.#toldOf(e.threadId, e);
        // Another verdict may count now.
        if (!own) this.#lookAt((_, id) => id === e.threadId);
        break;
      }
      case "criterion": {
        const { taskId } = op.value as { taskId: string };
        this.#settle.add(taskId);
        this.#lookAt((f) => f.taskId === taskId);
        break;
      }
      case "checkDefinition":
        this.#lookAt(() => true);
        break;
      case "thread":
        this.#threadWritten(op.value as Thread);
        break;
      case "checkout":
        if (this.#any((f) => f.checkoutId === op.ref.id)) this.#follow = true;
    }
  }

  /** A result or a Receipt. Whoever wrote it doesn't know its freshness, so this has a look. */
  #resultWritten(threadId: string, r: Result): void {
    this.#toldOf(threadId, r);
    if (r.freshness) return;
    this.#settle.add(threadId);
    this.#lookAt((_, id) => id === threadId);
  }

  #toldOf(threadId: string, r: Result): void {
    const told = this.#followed.get(threadId)?.told;
    if (r.freshness) told?.set(r.id, JSON.stringify(r.freshness));
    else told?.delete(r.id);
  }

  #threadWritten(t: Thread): void {
    const f = this.#followed.get(t.id);
    if (t.activeTurnId) this.#writing.set(t.id, t.checkoutId);
    else if (this.#writing.delete(t.id) && t.checkoutId) {
      // The agent is done: what it changed since the last read counts now.
      for (const x of this.#followed.values()) {
        if (x.checkoutId === t.checkoutId && x.path) this.#refresh(x.path);
      }
    }
    // Its files are elsewhere now, or it's a new attempt at a followed task.
    if (f ? f.checkoutId !== t.checkoutId : this.#any((x) => x.taskId === t.taskId)) {
      this.#follow = true;
    }
  }

  #any(match: (f: Followed) => boolean): boolean {
    return [...this.#followed.values()].some(match);
  }

  #lookAt(match: (f: Followed, threadId: string) => boolean): void {
    for (const [id, f] of this.#followed) if (match(f, id)) this.#look.add(id);
  }

  // ── What to do about it ─────────────────────────────────────────────────────────────────────

  #wake(): void {
    const work = this.#follow || this.#settleAll || this.#settle.size > 0 || this.#look.size > 0;
    if (!work || this.#running || this.#closed) return;
    this.#running = this.#work()
      .catch((err) => {
        if (!(err instanceof Halted)) this.#core.log("results weren't brought up to date", err);
      })
      .finally(() => {
        this.#running = null;
        this.#wake();
      });
  }

  async #work(): Promise<void> {
    if (this.#follow) {
      this.#follow = false;
      await this.#followOpen();
    }
    if (this.#settleAll || this.#settle.size > 0) {
      const of = this.#settleAll ? null : threadsNamed([...this.#settle]);
      this.#settleAll = false;
      this.#settle.clear();
      await this.#lane((tx) => settleVerdicts(this.#core, tx, of));
    }
    if (this.#look.size === 0) return;
    const ids = [...this.#look];
    this.#look.clear();
    await this.#lane(async (tx) => {
      const e = await readEvidence(this.#core.store, this.#core.trees, theseThreads(ids));
      for (const id of ids) this.#publish(tx, id, e);
    });
    for (const id of ids) {
      const path = this.#followed.get(id)?.path;
      if (path) this.#refresh(path);
    }
  }

  #lane(build: (tx: Tx) => Promise<void>): Promise<void> {
    return this.#core.global.run(async () => {
      const tx = new Tx();
      await build(tx);
      this.#own.add(tx);
      await this.#core.commit(tx);
    });
  }

  /** The threads clients have open now, where their files are, and those they left a moment ago. */
  async #followOpen(): Promise<void> {
    const { bus, ports, store, trees } = this.#core;
    const open = bus.topics().flatMap((r) => {
      const { topic, threadId, taskId } = r as Record<string, string | undefined>;
      return topic === "thread" ? (threadId ?? []) : topic === "task" ? (taskId ?? []) : [];
    });
    const t = threadsNamed(open);
    const rows = await store.all(
      `SELECT t.id, t.task_id, t.checkout_id,
         CASE WHEN json_extract(c.doc, '$.removedAt') IS NULL THEN nullif(c.path, '') END AS path
       FROM threads t LEFT JOIN checkouts c ON c.id = t.checkout_id AND c.kind != 'conversationOnly'
       WHERE t.id IN (${t.ids})`,
      { of: t.of },
    );
    const now = ports.clock.now();
    for (const f of this.#followed.values()) f.leftAt ??= now;
    for (const row of rows) {
      const id = String(row.id);
      const path = row.path === null ? null : String(row.path);
      const old = this.#followed.get(id);
      const same = old?.path === path;
      this.#followed.set(id, {
        taskId: String(row.task_id),
        checkoutId: row.checkout_id === null ? null : String(row.checkout_id),
        path,
        told: same ? old.told : new Map(),
        results: old?.results ?? "none",
        leftAt: null,
      });
      if (!same) this.#look.add(id);
    }
    for (const [id, f] of this.#followed) {
      if (f.leftAt !== null && now - f.leftAt >= LINGER_MS) this.#followed.delete(id);
    }
    trees.follow(new Set([...this.#followed.values()].flatMap((f) => f.path ?? [])));
    if (this.#lingering || !this.#any((f) => f.leftAt !== null)) return;
    this.#lingering = ports.clock.setTimer(LINGER_MS, () => {
      this.#lingering = null;
      this.#follow = true;
      this.#wake();
    });
  }

  /** Publishes what a thread's clients don't know yet about the freshness of its results. */
  #publish(tx: Tx, threadId: string, e: Evidence): void {
    const f = this.#followed.get(threadId);
    if (!f) return;
    const mine = <T extends { threadId: string }>(list: T[]) =>
      list.filter((x) => x.threadId === threadId);
    const verdicts = mine(e.evaluations);
    // Only one verdict per criterion counts. The others matter when they become current (the files
    // were put back) or stop being it; that an old one is stale isn't worth a change each.
    const counting = new Set(e.criteria.map((c) => verdictOf(c, verdicts, threadId)?.id));
    const toTell = verdicts.filter(
      (v) => counting.has(v.id) || v.freshness.state === "current" || f.told.has(v.id),
    );
    const receipts = mine(e.receipts);
    // Its Receipt may name a run on the base that another attempt made (M4.4).
    const named = new Set<string>(receipts.flatMap((r) => r.reproRunIds ?? []));
    const runs = e.checkRuns.filter(
      (r) => r.freshness && (r.threadId === threadId || named.has(r.id)),
    );
    const results: [Upsert["ref"]["type"], string, Result[]][] = [
      ["receipt", `thread:${threadId}`, receipts],
      ["checkRun", `thread:${threadId}`, runs],
      ["criterionEvaluation", `task:${f.taskId}`, toTell],
    ];
    // Files that changed again are about to be read: what they were is no news.
    const behind = f.path !== null && this.#core.trees.known(f.path).behind;
    f.results = "none";
    for (const [type, route, list] of results) {
      for (const r of list) {
        const fresh = JSON.stringify(r.freshness);
        if (r.target !== "base") {
          if (r.freshness?.state !== "stale") f.results = "open";
          else if (f.results === "none") f.results = "stale";
        }
        if (fresh === (f.told.get(r.id) ?? UNKNOWN) || (behind && fresh === UNKNOWN)) continue;
        tx.change({ op: "upsert", ref: { type, id: r.id }, value: r } as Upsert, [route]);
      }
    }
  }

  /**
   * Reads a folder's files again if that could change an answer (§9.3). While an agent writes and
   * everything is stale already, only the end of its turn can.
   */
  #refresh(path: string): void {
    const on = [...this.#followed.values()].filter((f) => f.path === path);
    const open = on.some((f) => f.results === "open");
    const writing = [...this.#writing.values()];
    if (!open && on.some((f) => f.checkoutId && writing.includes(f.checkoutId))) return;
    if (open || on.some((f) => f.results === "stale")) this.#core.trees.refresh(path, !open);
  }
}
