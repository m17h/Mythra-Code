// Check runs (lifecycle.md §9.1, PLAN.md M2.10): approved candidate checks run in the thread's
// checkout, one at a time, each holding the checkout's writer lease for its whole run (K2-K10). A
// turn that wants the checkout supersedes the run: it's cancelled, its tree killed, the lease
// released, and only then does the turn start (L5). Freshness is recomputed from the live tree on
// every read, so a result goes stale after an edit and is current again after a revert.
import path from "node:path";
import type { engine } from "@mythra/core";
import { checkFreshness, type Env, runCheck, type Spawner } from "@mythra/exec";
import type { Git } from "@mythra/git";
import type {
  CheckDefinition,
  CheckId,
  CheckRun,
  CheckRunId,
  Freshness,
  ThreadId,
  TurnId,
} from "@mythra/protocol";
import { type Attached, invalidState, loadThread, notFound, parseAll, type Tx } from "./base.ts";
import type { CheckDefinitions } from "./check-defs.ts";
import { LIVE_CHECK, liveTreeFor, type PlannedRuns, planRuns } from "./check-plan.ts";
import type { Outputs } from "./outputs.ts";

const LIVE_STATUSES: readonly CheckRun["status"][] = [
  "queued",
  "preparing",
  "running",
  "verifying",
];
const RESULT: readonly CheckRun["status"][] = ["passed", "failed"];
type CancelReason = NonNullable<CheckRun["cancelReason"]>;

export interface CheckRunOptions {
  spawner: Spawner;
  git: Git;
  env?: Env | undefined;
  /** A batch ran to its end (nothing gave way to a turn or a stop): its thread's set settled. */
  settled?: (threadId: ThreadId, tree: string | null) => void;
}

/** The runs queued together for one thread; they run in order, one lease each. */
interface Batch {
  threadId: ThreadId;
  runs: CheckRun[];
  /** Runs cancelled before or while they ran, and why. */
  cancelled: Map<string, CancelReason>;
  /** A turn wants the checkout: everything left in the batch gives way. */
  superseded: boolean;
  stopping: boolean;
  /** Land holds the checkout's Git-op lease: the runs take none of their own. */
  held: boolean;
  current: { id: string; abort: AbortController } | null;
  done: Promise<void>;
}

export class CheckRuns {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #defs: CheckDefinitions;
  readonly #o: CheckRunOptions;
  readonly #batches = new Map<ThreadId, Batch>();
  readonly #byRun = new Map<string, Batch>();

  constructor(a: Attached, outputs: Outputs, defs: CheckDefinitions, o: CheckRunOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#defs = defs;
    this.#o = o;
  }

  /** Running checks keep the engine from idling (§10.1). */
  activeWork(): number {
    return this.#batches.size;
  }

  /** K10: runs that were live when the engine stopped end `cancelled` (`engineStopped`). */
  async recover(): Promise<void> {
    const rows = parseAll<CheckRun>(
      await this.#a.store.all(`SELECT doc FROM check_runs WHERE status IN ${LIVE_CHECK}`),
    );
    if (rows.length === 0) return;
    for (const threadId of new Set(rows.map((r) => r.threadId))) {
      await this.#inThread(threadId, (s) => {
        for (const r of rows.filter((x) => x.threadId === threadId)) {
          const run: CheckRun = { ...r, status: "cancelled", cancelReason: "engineStopped" };
          this.#put(s.tx, { ...run, endedAt: s.at });
          s.checkRunChanged(run);
        }
      }).catch((err) => this.#a.log(`check runs on ${threadId} weren't ended`, err));
    }
    await this.#a.write((tx) =>
      tx.write({
        sql: "UPDATE outputs SET ended = 1 WHERE source_kind = 'checkRun' AND ended = 0",
      }),
    );
  }

  /** `checks.run`: the thread's approved checks (or the ones named), now. */
  async run(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as { threadId: ThreadId; checkIds?: CheckId[] };
    const tree = typeof call.prepared === "string" ? call.prepared : null;
    const planned = await this.plan(a.threadId, { checkIds: a.checkIds, tree, strict: true });
    if (!planned || planned.runs.length === 0) {
      throw invalidState("noChecks", "this project has no approved checks to run");
    }
    this.insert(tx, planned, call.at);
    tx.afterCommit(() => this.launch(planned));
    return { checkRunIds: planned.runs.map((r) => r.id) };
  }

  /** The live tree for `checks.run`, read before the command enters the global lane. */
  prepareRun(args: unknown): Promise<string | null> {
    return liveTreeFor(this.#a, (args as { threadId: ThreadId }).threadId);
  }

  /** K1's guards and the runs to queue (see `planRuns`). */
  plan(
    threadId: ThreadId,
    o: {
      checkIds?: CheckId[] | undefined;
      tree: string | null;
      turnId?: TurnId;
      strict: boolean;
      held?: boolean;
    },
  ): Promise<PlannedRuns | null> {
    return planRuns(this.#a, this.#defs, threadId, { ...o, running: this.#batches.has(threadId) });
  }

  /** Writes the queued runs and their outputs. */
  insert(tx: Tx, p: PlannedRuns, at: string): void {
    for (const r of p.runs) {
      this.#outputs.create(tx, {
        id: r.outputId,
        kind: "checkRun",
        sourceId: r.id,
        at,
        spill: true,
      });
      tx.write({
        sql: `INSERT INTO check_runs (id, check_id, check_version, thread_id, turn_id, status,
                output_id, started_at, ended_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
        params: [
          r.id,
          r.checkId,
          r.checkVersion,
          r.threadId,
          r.turnId ?? null,
          r.status,
          r.outputId,
          JSON.stringify(r),
        ],
        expectChanges: 1,
      });
      this.#publish(tx, r);
    }
  }

  /** Starts the batch once its rows are committed; resolves when it ended. */
  launch(p: PlannedRuns, held = false): Promise<void> {
    // Closed: the rows stay queued and the next start ends them (K10).
    if (p.runs.length === 0 || this.#a.closed) return Promise.resolve();
    const running = this.#batches.get(p.threadId);
    if (running) {
      // Two batches planned at once: this one waits its turn, so no row stays queued for ever.
      return running.done.then(() => this.launch(p, held));
    }
    const b: Batch = {
      threadId: p.threadId,
      runs: p.runs,
      cancelled: new Map(),
      superseded: false,
      stopping: false,
      held,
      current: null,
      done: Promise.resolve(),
    };
    this.#batches.set(p.threadId, b);
    for (const r of p.runs) this.#byRun.set(r.id, b);
    b.done = this.#runBatch(b)
      .catch((err) => this.#a.log(`checks on ${p.threadId} failed`, err))
      .finally(() => {
        this.#batches.delete(p.threadId);
        for (const r of p.runs) this.#byRun.delete(r.id);
      });
    return b.done;
  }

  /**
   * Land (M4.8): every approved check now, in the checkout whose Git-op lease Land holds (the runs
   * take no lease of their own). Resolves with the runs as they ended.
   */
  async runForLand(threadId: ThreadId, tree: string): Promise<CheckRun[]> {
    const planned = await this.plan(threadId, { tree, strict: true, held: true });
    if (!planned || planned.runs.length === 0) return [];
    await this.#inThread(threadId, (s) => {
      this.insert(s.tx, planned, s.at);
      for (const r of planned.runs) s.checkRunChanged(r);
    });
    await this.launch(planned, true);
    const ids = JSON.stringify(planned.runs.map((r) => r.id));
    return parseAll<CheckRun>(
      await this.#a.store.all(
        "SELECT doc FROM check_runs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id",
        [ids],
      ),
    );
  }

  /** K8 (`user`). A run that already ended is left as it is. */
  async cancel(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { checkRunId } = call.args as { checkRunId: CheckRunId };
    const run = await this.#load(checkRunId);
    if (!LIVE_STATUSES.includes(run.status)) return {};
    const b = this.#byRun.get(run.id);
    if (b) {
      b.cancelled.set(run.id, "user");
      if (b.current?.id === run.id) b.current.abort.abort();
      return {};
    }
    // Live in the database but not in this engine: nothing runs it any more.
    tx.afterCommit(() => this.#orphan(run, "user"));
    return {};
  }

  /** L5/K8: a turn wants the checkout. Everything left in the batch gives way. */
  supersede(e: { checkRunId: CheckRunId }): void {
    const b = this.#byRun.get(e.checkRunId);
    if (!b) {
      void this.#load(e.checkRunId).then(
        (run) => (LIVE_STATUSES.includes(run.status) ? this.#orphan(run, "superseded") : undefined),
        (err) => this.#a.log(`check run ${e.checkRunId} couldn't give way`, err),
      );
      return;
    }
    b.superseded = true;
    b.current?.abort.abort();
  }

  async get(checkRunId: string): Promise<{ checkRun: CheckRun }> {
    const run = await this.#load(checkRunId);
    return { checkRun: await this.withFreshness(run) };
  }

  /** A result's freshness against the thread's live tree (§9.3); only results have one. */
  async withFreshness(run: CheckRun): Promise<CheckRun> {
    if (!RESULT.includes(run.status)) return run;
    const freshness = await this.#freshness(run);
    return freshness ? { ...run, freshness } : run;
  }

  /** Engine stop: running checks are cancelled (`engineStopped`, K10) and their trees killed. */
  async close(): Promise<void> {
    for (const b of this.#batches.values()) {
      b.stopping = true;
      b.current?.abort.abort();
    }
    await Promise.all([...this.#batches.values()].map((b) => b.done));
  }

  async #freshness(run: CheckRun): Promise<Freshness | null> {
    const store = this.#a.store;
    const [def] = parseAll<CheckDefinition>(
      await store.all("SELECT doc FROM check_definitions WHERE id = ?", [run.checkId]),
    );
    let live: string | null = null;
    try {
      const ctx = await loadThread(store, run.threadId);
      if (ctx.checkout?.path) live = await this.#a.host.ports.git.liveTree(ctx.checkout.path);
    } catch {
      live = null;
    }
    const definition = def ?? { version: 0, state: "disabled" as const };
    return checkFreshness(
      { treeIdentity: run.tree, checkVersion: run.checkVersion },
      { treeIdentity: live, definition },
    );
  }

  async #runBatch(b: Batch): Promise<void> {
    for (const queued of b.runs) {
      const early = this.#reason(b, queued.id);
      if (early) {
        await this.#inThread(b.threadId, (s) =>
          this.#endIn(s, { ...queued, status: "cancelled", cancelReason: early }),
        );
        continue;
      }
      await this.#runOne(b, queued);
    }
    if (!b.superseded && !b.stopping) this.#o.settled?.(b.threadId, b.runs[0]?.tree ?? null);
  }

  async #runOne(b: Batch, queued: CheckRun): Promise<void> {
    const host = this.#a.host;
    const def = await this.#defs.load(queued.checkId).catch(() => null);
    const ctx = await loadThread(this.#a.store, b.threadId);
    const dir = ctx.checkout?.path ?? "";
    if (def?.state !== "approved" || def.version !== queued.checkVersion || dir === "") {
      // The definition changed after it was queued (I-K2): nothing runs.
      await this.#inThread(b.threadId, (s) => this.#endIn(s, { ...queued, status: "cancelled" }));
      return;
    }
    let run: CheckRun = { ...queued, status: "running" };
    const start = (tx: Tx, at: string, s: engine.FeatureStep) => {
      run = { ...queued, status: "running", startedAt: at };
      this.#put(tx, run);
      s.checkRunChanged(run);
    };
    // K2: the writer lease, with the run's start in the same transaction (Land holds it already).
    const got = b.held
      ? await this.#inThread(b.threadId, (s) => start(s.tx, s.at, s)).then(() => ({ ok: true }))
      : await host.lease({
          threadId: b.threadId,
          op: { type: "acquireCheck", checkRunId: run.id },
          write: (tx, at, _c, s) => start(tx, at, s),
        });
    if (!got.ok) {
      // A turn got the checkout first (I-K3): the rest of the batch gives way too.
      b.superseded = true;
      await this.#inThread(b.threadId, (s) =>
        this.#endIn(s, { ...queued, status: "cancelled", cancelReason: "superseded" }),
      );
      return;
    }
    const abort = new AbortController();
    b.current = { id: run.id, abort };
    if (this.#reason(b, run.id)) abort.abort();
    let final: CheckRun;
    try {
      const rec = await runCheck({
        spawner: this.#o.spawner,
        git: this.#o.git,
        checkoutDir: dir,
        definition: def,
        snapshotScope: "checks",
        outputPath: path.join(this.#outputs.spillDir(run.outputId), "check.log"),
        signal: abort.signal,
        ...(this.#o.env ? { env: this.#o.env } : {}),
        onOutput: (data, offset) => this.#outputs.append(run.outputId, offset, data),
      });
      const reason =
        rec.status === "cancelled" && !rec.needsReapproval ? this.#reason(b, run.id) : null;
      final = {
        ...run,
        status: rec.status,
        ...(reason ? { cancelReason: reason } : {}),
        tree: rec.tree,
        ...(rec.treeAfter ? { treeAfter: rec.treeAfter } : {}),
        ...(rec.exitCode === undefined ? {} : { exitCode: rec.exitCode }),
        durationMs: rec.durationMs,
        ...(rec.mutated === undefined ? {} : { mutated: rec.mutated }),
        ...(rec.mutatedFiles?.length ? { mutatedFiles: rec.mutatedFiles } : {}),
        toolchain: rec.toolchain,
        outputTruncated: rec.outputTruncated,
      };
      if (rec.needsReapproval) {
        await this.#a.write((tx) => this.#defs.markNeedsReapproval(tx, def));
      }
    } catch (err) {
      this.#a.log(`check run ${run.id} failed to run`, err);
      final = { ...run, status: "errored" };
    } finally {
      b.current = null;
    }
    // K6-K9: the result and the lease's release in one transaction; the release wakes a waiting turn.
    if (b.held) {
      await this.#inThread(b.threadId, (s) => this.#endIn(s, final));
      return;
    }
    await host.lease({
      threadId: b.threadId,
      op: { type: "release", holderId: run.id },
      write: (_tx, _at, _c, s) => this.#endIn(s, final),
    });
  }

  /** Why the batch stopped this run, if it did. */
  #reason(b: Batch, id: string): CancelReason | null {
    return (
      b.cancelled.get(id) ?? (b.stopping ? "engineStopped" : b.superseded ? "superseded" : null)
    );
  }

  /** A live row no batch in this engine runs: end it and free a lease it may still hold. */
  async #orphan(run: CheckRun, reason: CancelReason): Promise<void> {
    await this.#a.host.lease({
      threadId: run.threadId,
      op: { type: "release", holderId: run.id },
      write: (_tx, _at, _c, s) =>
        this.#endIn(s, { ...run, status: "cancelled", cancelReason: reason }),
    });
  }

  async #load(id: string): Promise<CheckRun> {
    const [run] = parseAll<CheckRun>(
      await this.#a.store.all("SELECT doc FROM check_runs WHERE id = ?", [id]),
    );
    if (!run) throw notFound("check run", id);
    return run;
  }

  /** Writes in the thread's actor, so its activity and Desk entries follow the run. */
  async #inThread(threadId: ThreadId, build: (s: engine.FeatureStep) => void): Promise<void> {
    if (this.#a.closed) return;
    await this.#a.host.thread(threadId, build);
  }

  /** Ends the run in the thread's step, at the step's time. */
  #endIn(s: engine.FeatureStep, run: CheckRun): void {
    const ended = { ...run, endedAt: s.at };
    this.#end(s.tx, ended);
    s.checkRunChanged(ended);
  }

  /** The run's final row; its output ends with it. */
  #end(tx: Tx, run: CheckRun): void {
    this.#outputs.end(tx, run.outputId);
    this.#put(tx, run, this.#outputs.routes(run.outputId));
    tx.afterCommit(() => this.#outputs.forget(run.outputId));
  }

  #put(tx: Tx, run: CheckRun, extra: string[] = []): void {
    tx.write({
      sql: `UPDATE check_runs SET status = ?, started_at = ?, ended_at = ?, doc = ? WHERE id = ?`,
      params: [run.status, run.startedAt ?? null, run.endedAt ?? null, JSON.stringify(run), run.id],
      expectChanges: 1,
    });
    this.#publish(tx, run, extra);
  }

  #publish(tx: Tx, run: CheckRun, extra: string[] = []): void {
    tx.change({ op: "upsert", ref: { type: "checkRun", id: run.id }, value: run }, [
      `thread:${run.threadId}`,
      ...extra,
    ]);
  }
}
