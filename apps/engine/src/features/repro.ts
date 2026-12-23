// Reproduction checks (lifecycle.md §9.1 K11-K15, PLAN.md M4.4): each run gets a throwaway copy of
// exactly one snapshot, set up like a new worktree of the project, with the approved scripts in
// place. The copy goes when the run ends, and at the next start if the engine was cut off. Nothing
// here touches a checkout, so no run takes a lease, waits for a turn or gives way to one; a newer
// Receipt of the same attempt stops the ones that would only judge its older files.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { engine } from "@mythra/core";
import { type Env, type ReproductionRecord, runReproduction, type Spawner } from "@mythra/exec";
import { DisposableTrees, type Git } from "@mythra/git";
import type { CheckId, CheckRun, CheckRunId, Receipt, ThreadId } from "@mythra/protocol";
import { type Attached, invalidState, Lane, type Tx } from "./base.ts";
import type { CheckDefinitions } from "./check-defs.ts";
import { endRun, insertRuns, putRun } from "./check-rows.ts";
import type { Outputs } from "./outputs.ts";
import { nameReproductions, type PlannedReproductions, planReproductions } from "./repro-plan.ts";
import { latestReceipt, noReceipt, readScripts } from "./repro-scripts.ts";

type CancelReason = NonNullable<CheckRun["cancelReason"]>;

export interface ReproductionOptions {
  spawner: Spawner;
  git: Git;
  env?: Env | undefined;
  /** Where the copies go, under the engine's data folder. Nothing else may use it. */
  treesDir: string;
  /** The setup command's limit, as for a new worktree. Default 15 minutes. */
  setupTimeoutMs?: number | undefined;
}

interface Job {
  plan: PlannedReproductions;
  head: string;
  run: CheckRun;
  abort: AbortController;
  /** Why it was stopped, if it was. */
  reason: CancelReason | null;
  started: boolean;
  ended: boolean;
}

/** How long an engine stop waits for copies to go; the next start removes the rest. */
const CLOSE_MS = 2000;

export class Reproductions {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #defs: CheckDefinitions;
  readonly #o: ReproductionOptions;
  readonly #trees: DisposableTrees;
  /** Queued and running, until the copy is gone. */
  readonly #jobs = new Map<string, Job>();
  /** One run at a time in each project. */
  readonly #lanes = new Map<string, Lane>();
  #sweeping: Promise<void> = Promise.resolve();

  constructor(a: Attached, outputs: Outputs, defs: CheckDefinitions, o: ReproductionOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#defs = defs;
    this.#o = o;
    this.#trees = new DisposableTrees(o.git, o.treesDir);
  }

  activeWork(): number {
    return this.#jobs.size;
  }

  /** Removes the copies a crash left, in the background. Their runs ended with the rest (K10). */
  recover(): void {
    this.#sweeping = this.#sweep();
  }

  /** K11: what this Receipt's checks still need, or null when its task has none. */
  plan(receipt: Receipt, named?: readonly CheckId[]): Promise<PlannedReproductions | null> {
    return planReproductions(this.#a, this.#o.git, receipt, named);
  }

  /** `checks.run`, before its turn on the global lane: the named checks on the latest Receipt. */
  async planNamed(threadId: ThreadId, named: readonly CheckId[]): Promise<PlannedReproductions> {
    const receipt = await latestReceipt(this.#a.store, threadId);
    if (!receipt) throw noReceipt();
    const plan = await this.plan(receipt, named);
    if (!plan) throw invalidState("noTree", "The files to check aren't kept any more.");
    return plan;
  }

  /** `checks.run`: queues the runs and names them on the Receipt they were planned for. */
  async run(call: engine.CommandCall, tx: Tx, p: PlannedReproductions): Promise<CheckRunId[]> {
    const receipt = await latestReceipt(this.#a.store, p.threadId);
    if (receipt?.id !== p.receiptId) {
      throw invalidState("newReceipt", "A newer Receipt just came in. Run the check on that one.");
    }
    const named = await nameReproductions(this.#a.store, receipt, p.runs);
    await this.insert(tx, p, call.at);
    tx.write({
      sql: "UPDATE receipts SET body = ?, packed = NULL WHERE id = ?",
      params: [JSON.stringify(named), named.id],
      expectChanges: 1,
    });
    tx.change({ op: "upsert", ref: { type: "receipt", id: named.id }, value: named }, [
      `thread:${named.threadId}`,
      `task:${named.taskId}`,
    ]);
    tx.afterCommit(async () => {
      this.launch(p);
      // The thread's activity and Desk entries follow from its own step.
      await this.#a.host.thread(p.threadId, (s) => {
        for (const c of p.copies) s.checkRunChanged(c.run);
      });
    });
    return p.runs.map((r) => r.id);
  }

  async insert(tx: Tx, p: PlannedReproductions, at: string): Promise<void> {
    const runs = p.copies.map((c) => c.run);
    insertRuns(tx, this.#outputs, runs, at, await this.#topics(p));
  }

  /** Starts the queued runs once their rows are committed and `after` (the other checks) is over. */
  launch(p: PlannedReproductions, after: Promise<void> = Promise.resolve()): void {
    if (this.#a.closed) return; // the rows stay queued and the next start ends them (K10)
    const jobs = p.copies.map(
      (c): Job => ({
        plan: p,
        ...c,
        abort: new AbortController(),
        reason: null,
        started: false,
        ended: false,
      }),
    );
    // K15: a newer Receipt. The base is the task's, so its runs go on; so does another check of the
    // same Receipt.
    const current = new Set(p.runs.map((r) => r.id));
    for (const { run, plan } of this.#jobs.values()) {
      const own = run.threadId === p.threadId && run.target === "attempt";
      const older = own && plan.receiptId !== p.receiptId && !current.has(run.id);
      if (older) this.cancel(run.id, "superseded");
    }
    for (const j of jobs) this.#jobs.set(j.run.id, j);
    const lane = this.#lanes.get(p.projectId) ?? new Lane();
    this.#lanes.set(p.projectId, lane);
    void after.then(() => {
      for (const j of jobs) {
        lane
          .run(() => this.#work(j))
          .catch((err) => this.#a.log(`reproduction run ${j.run.id} failed`, err))
          .finally(() => this.#jobs.delete(j.run.id));
      }
    });
  }

  owns(checkRunId: string): boolean {
    return this.#jobs.has(checkRunId);
  }

  /** K8: a queued run ends at once, a running one when its processes are gone. */
  cancel(checkRunId: string, reason: CancelReason): void {
    const job = this.#jobs.get(checkRunId);
    if (!job || job.reason) return;
    job.reason = reason;
    job.abort.abort();
    if (job.started) return;
    this.#jobs.delete(checkRunId);
    this.#end(job, { status: "cancelled" }).catch((err) =>
      this.#a.log(`reproduction run ${checkRunId} wasn't ended`, err),
    );
  }

  /** Engine stop: running checks are cancelled (K10) and their copies removed, if there's time. */
  async close(): Promise<void> {
    for (const j of this.#jobs.values()) {
      j.reason ??= "engineStopped";
      j.abort.abort();
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(done, CLOSE_MS);
    });
    const idle = [...this.#lanes.values()].map((l) => l.idle());
    await Promise.race([Promise.all([this.#sweeping, ...idle]), late]);
    clearTimeout(timer);
  }

  async #work(job: Job): Promise<void> {
    if (job.reason || this.#a.closed) return; // ended when it was cancelled, or by the next start
    const { plan, run, abort } = job;
    const def = await this.#defs.load(run.checkId).catch(() => null);
    if (def?.state !== "approved" || def.version !== run.checkVersion) {
      // The definition changed after it was queued (I-K2): nothing runs.
      await this.#end(job, { status: "cancelled" });
      return;
    }
    job.started = true;
    await this.#put(job, { status: "preparing", startedAt: this.#a.now() });
    // What an earlier run couldn't delete yet, before one more copy.
    await this.#sweep();
    try {
      const pins = await readScripts(this.#a, def);
      await this.#trees.use(
        { repo: plan.repo, head: job.head, tree: run.tree },
        async (dir) => {
          const record = await runReproduction({
            spawner: this.#o.spawner,
            dir,
            definition: def,
            pins,
            setupCommand: plan.setupCommand,
            setupTimeoutMs: this.#o.setupTimeoutMs ?? 15 * 60_000,
            env: this.#o.env,
            signal: abort.signal,
            outputPath: this.#log(run),
            onOutput: (data, offset) => this.#outputs.append(run.outputId, offset, data),
            onRunning: () => {
              this.#put(job, { status: "running" }).catch((err) =>
                this.#a.log(`reproduction run ${run.id} runs, but isn't shown as running`, err),
              );
            },
          });
          await this.#end(job, record);
        },
        {
          signal: abort.signal,
          onLeft: (err) => this.#a.log(`the copy for ${run.id} is still there`, err),
        },
      );
    } catch (err) {
      if (job.ended) throw err;
      if (abort.signal.aborted) {
        await this.#end(job, { status: "cancelled" });
        return;
      }
      this.#a.log(`reproduction run ${run.id} couldn't run`, err);
      await this.#explain(run, err);
      await this.#end(job, { status: "errored" });
    }
  }

  /** The run's next state, published to every attempt of its task: they share the base's runs. */
  async #put(job: Job, next: Partial<CheckRun>): Promise<void> {
    if (job.ended || this.#a.closed) return;
    job.run = { ...job.run, ...next };
    const { run } = job;
    await this.#a.host.thread(run.threadId, async (s) => {
      const topics = await this.#topics(job.plan);
      if (run.endedAt) endRun(s.tx, this.#outputs, run, topics);
      else putRun(s.tx, run, topics);
      s.checkRunChanged(run);
    });
  }

  async #end(job: Job, r: Partial<ReproductionRecord> & Pick<CheckRun, "status">): Promise<void> {
    const why = r.status === "cancelled" && job.reason ? { cancelReason: job.reason } : {};
    const ended = this.#put(job, { ...r, ...why, endedAt: this.#a.now() });
    job.ended = true;
    await ended;
  }

  /** The copy couldn't be made: the run's output says why. */
  async #explain(run: CheckRun, err: unknown): Promise<void> {
    const why = err instanceof Error ? err.message : String(err);
    const text = `Couldn't make a copy of these files. The check didn't run.\n${why}\n`;
    const log = this.#log(run);
    await mkdir(path.dirname(log), { recursive: true });
    await writeFile(log, text);
    this.#outputs.append(run.outputId, 0, text);
  }

  #log(run: CheckRun): string {
    return path.join(this.#outputs.spillDir(run.outputId), "check.log");
  }

  async #topics(p: Pick<PlannedReproductions, "taskId" | "threadId">): Promise<string[]> {
    const others = await this.#a.store.all<{ id: string }>(
      "SELECT id FROM threads WHERE task_id = ? AND id != ?",
      [p.taskId, p.threadId],
    );
    return [`task:${p.taskId}`, ...others.map((t) => `thread:${t.id}`)];
  }

  async #sweep(): Promise<void> {
    for (const err of await this.#trees.sweep()) {
      this.#a.log("an earlier check's copy is still there", err);
    }
  }
}
