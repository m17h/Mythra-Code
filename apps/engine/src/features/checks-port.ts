// The checks group behind the `checks` and `receipts` ports: check definitions, check runs, the
// basic Receipt and the Find run command. At a turn's end (lifecycle.md §2.1 steps 6-7) the
// Receipt and the post-run checks it lists are written in one transaction, then the checks start.
import type { engine } from "@mythra/core";
import type { Env, Spawner } from "@mythra/exec";
import type { Git } from "@mythra/git";
import type { Billing, CheckId, CheckRunId, QueryName, ThreadId, TurnId } from "@mythra/protocol";
import { type Attached, type Tx, unsupported } from "./base.ts";
import { CheckDefinitions } from "./check-defs.ts";
import { checkSetPassed } from "./check-plan.ts";
import { CheckRuns } from "./checks.ts";
import type { Outputs } from "./outputs.ts";
import { Receipts } from "./receipts.ts";
import { Reproductions } from "./repro.ts";
import { nameReproductions, type PlannedReproductions } from "./repro-plan.ts";
import { approveScripts, type SaveArgs } from "./repro-scripts.ts";
import { RunFinder } from "./run-find.ts";

export interface ChecksDeps {
  spawner: Spawner;
  git: Git;
  env?: Env | undefined;
  /** Scratch space for the Find run command's model turn (empty folders, removed after). */
  scratchDir: string;
  /** Where reproduction checks make their throwaway copies (M4.4); nothing else goes there. */
  treesDir: string;
  /** A worktree setup command's time limit, which a copy's setup has too. */
  setupTimeoutMs?: number | undefined;
  budgetReached(billing: Billing): boolean;
  usageRecorded(): void;
  findTimeoutMs?: number | undefined;
}

/** What `checks.run` reads before its turn on the global lane. */
interface PreparedRun {
  /** The checks for the thread's own checkout; undefined means every one, null none. */
  checkIds: CheckId[] | undefined | null;
  tree: string | null;
  repro: PlannedReproductions | null;
}

interface Ended {
  receipt: boolean;
  checks: boolean;
  /** The Receipt and the checks are written, or it's logged why not. */
  done: Promise<void>;
}

export class ChecksFeature {
  readonly defs: CheckDefinitions;
  readonly runs: CheckRuns;
  readonly repro: Reproductions;
  readonly receipts: Receipts;
  readonly finder: RunFinder;
  readonly #a: Attached;
  readonly #git: Git;
  readonly #ended = new Map<TurnId, Ended>();
  readonly #pending = new Set<Promise<void>>();

  constructor(a: Attached, outputs: Outputs, d: ChecksDeps) {
    this.#a = a;
    this.#git = d.git;
    this.defs = new CheckDefinitions(a);
    this.runs = new CheckRuns(a, outputs, this.defs, {
      spawner: d.spawner,
      git: d.git,
      env: d.env,
      settled: (threadId, tree) => this.#settled(threadId, tree),
    });
    this.repro = new Reproductions(a, outputs, this.defs, d);
    this.receipts = new Receipts(a, this.defs);
    this.finder = new RunFinder(a, {
      scratchDir: d.scratchDir,
      budgetReached: d.budgetReached,
      usageRecorded: d.usageRecorded,
      ...(d.findTimeoutMs === undefined ? {} : { timeoutMs: d.findTimeoutMs }),
    });
  }

  static handles(method: string): boolean {
    return (
      method.startsWith("checks.") ||
      method === "runConfig.find" ||
      method === "runConfig.dismissSuggestion"
    );
  }

  async prepare(call: Omit<engine.CommandCall, "prepared">): Promise<unknown> {
    if (call.method === "checks.run") return this.#prepareRun(call.args);
    if (call.method !== "checks.save") return undefined;
    const args = call.args as SaveArgs;
    return args.draft.kind === "reproduction"
      ? approveScripts(this.#a, this.#git, args)
      : undefined;
  }

  async command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    switch (call.method) {
      case "checks.save":
        return this.defs.save(call, tx);
      case "checks.reapprove":
        return this.defs.reapprove(call, tx);
      case "checks.setEnabled":
        return this.defs.setEnabled(call, tx);
      case "checks.remove":
        return this.defs.remove(call, tx);
      case "checks.run":
        return this.#run(call, tx);
      case "checks.cancel": {
        const { checkRunId } = call.args as { checkRunId: CheckRunId };
        if (!this.repro.owns(checkRunId)) return this.runs.cancel(call, tx);
        tx.afterCommit(() => this.repro.cancel(checkRunId, "user"));
        return {};
      }
      case "runConfig.find":
        return this.finder.find(call, tx);
      case "runConfig.dismissSuggestion":
        return this.finder.dismiss(call, tx);
      default:
        throw unsupported(call.method);
    }
  }

  /** The queries this group answers, or undefined for someone else's. */
  query(method: QueryName, p: Record<string, unknown>): Promise<unknown> | undefined {
    switch (method) {
      case "checks.suggest":
        return this.defs.suggest(p.projectId as string);
      case "checkRun.get":
        return this.runs.get(p.checkRunId as string);
      case "receipt.get":
        return this.#receipt(p.receiptId as string);
      case "receipt.list":
        return this.#receipts(p.threadId as ThreadId, (p.limit as number | undefined) ?? 20);
      default:
        return undefined;
    }
  }

  receiptTurnEnded(e: engine.TurnEndedEvent): Promise<void> {
    return this.#mark(e, "receipt");
  }

  checksTurnEnded(e: engine.TurnEndedEvent): Promise<void> {
    return this.#mark(e, "checks");
  }

  supersede(e: { checkRunId: CheckRunId }): void {
    this.runs.supersede(e);
  }

  /** Land (M4.8): every approved check on what will land; each run's check name and status. */
  async landChecks(e: { threadId: ThreadId; tree: string }) {
    const runs = await this.runs.runForLand(e.threadId, e.tree);
    return Promise.all(
      runs.map(async (r) => ({
        name: (await this.defs.load(r.checkId).catch(() => null))?.name ?? r.command,
        status: r.status,
      })),
    );
  }

  async recover(): Promise<void> {
    await this.runs.recover();
    this.repro.recover();
    await this.finder.recover();
  }

  activeWork(): number {
    return this.runs.activeWork() + this.repro.activeWork() + this.finder.activeWork();
  }

  async close(): Promise<void> {
    await Promise.all([...this.#pending]);
    await Promise.all([this.runs.close(), this.repro.close(), this.finder.close()]);
  }

  /** The named reproduction checks go to their own runner, on copies of the latest Receipt's files. */
  async #prepareRun(args: unknown): Promise<PreparedRun> {
    const { threadId, checkIds } = args as { threadId: ThreadId; checkIds?: CheckId[] };
    const named: CheckId[] = [];
    const own: CheckId[] = [];
    for (const id of checkIds ?? []) {
      ((await this.defs.load(id)).kind === "reproduction" ? named : own).push(id);
    }
    const none = named.length > 0 && own.length === 0;
    return {
      checkIds: none ? null : checkIds && own,
      tree: none ? null : await this.runs.prepareRun({ threadId }),
      repro: named.length > 0 ? await this.repro.planNamed(threadId, named) : null,
    };
  }

  async #run(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const p = call.prepared as PreparedRun;
    const { threadId } = call.args as { threadId: ThreadId };
    const copies = p.repro ? await this.repro.run(call, tx, p.repro) : [];
    if (p.checkIds === null) return { checkRunIds: copies };
    const own = await this.runs.run({ threadId, checkIds: p.checkIds, tree: p.tree }, call.at, tx);
    return { checkRunIds: [...own, ...copies] };
  }

  async #receipt(id: string) {
    const { receipt, checkRuns } = await this.receipts.get(id);
    const now = await this.#a.host.withFreshness(receipt.threadId, {
      receipts: [receipt],
      checkRuns,
    });
    return { receipt: now.receipts[0] ?? receipt, checkRuns: now.checkRuns };
  }

  async #receipts(threadId: ThreadId, limit: number) {
    const { receipts } = await this.receipts.list(threadId, limit);
    return { receipts: (await this.#a.host.withFreshness(threadId, { receipts })).receipts };
  }

  /** Core calls the receipt hook, then the checks hook, in one go: both are handled together. */
  #mark(e: engine.TurnEndedEvent, what: "receipt" | "checks"): Promise<void> {
    let m = this.#ended.get(e.turnId);
    if (!m) {
      const done = Promise.resolve()
        .then(() => this.#turnEnded(e))
        .catch((err) => this.#a.log(`turn ${e.turnId}: receipt or checks failed`, err))
        .finally(() => this.#pending.delete(done));
      this.#pending.add(done);
      m = { receipt: false, checks: false, done };
      this.#ended.set(e.turnId, m);
    }
    m[what] = true;
    return m.done;
  }

  async #turnEnded(e: engine.TurnEndedEvent): Promise<void> {
    const m = this.#ended.get(e.turnId);
    this.#ended.delete(e.turnId);
    if (!m || this.#a.closed) return;
    const receipt = m.receipt ? await this.receipts.build(e) : null;
    const tree = m.checks ? await this.#tree(e) : null;
    const planned = m.checks
      ? await this.runs.plan(e.threadId, { tree, turnId: e.turnId, strict: false })
      : null;
    const runs = planned?.runs ?? [];
    // Planning reads scripts out of Git. If that fails the Receipt is still written, and its page
    // offers to run them.
    const repro = receipt
      ? await this.repro.plan(receipt).catch((err) => {
          this.#a.log(`turn ${e.turnId}: reproduction checks weren't planned`, err);
          return null;
        })
      : null;
    // Every check already has a result for this tree: the set settled as it stands.
    const current = planned !== null && runs.length === 0;
    if ((!receipt && runs.length === 0) || this.#a.closed) {
      if (current) this.#settled(e.threadId, tree);
      return;
    }
    // One step of the thread's actor, so its review state, activity and Desk entries follow.
    await this.#a.host.thread(e.threadId, async (s) => {
      let batch: Promise<void> | undefined;
      if (planned && runs.length) {
        this.runs.insert(s.tx, planned, s.at);
        s.tx.afterCommit(() => {
          batch = this.runs.launch(planned);
          return batch;
        });
      }
      if (receipt) {
        const all = [...(planned?.standing ?? []), ...runs];
        let r = { ...receipt, checkRunIds: all.map((x) => x.id) };
        if (repro) {
          r = await nameReproductions(this.#a.store, r, repro.runs);
          await this.repro.insert(s.tx, repro, s.at);
          s.tx.afterCommit(() => this.repro.launch(repro, batch));
        }
        this.receipts.insert(s.tx, r, s, [...all, ...(repro?.runs ?? [])]);
      } else {
        for (const run of runs) s.checkRunChanged(run);
      }
    });
    if (current) this.#settled(e.threadId, tree);
  }

  /** The thread's checks settled for `tree`: core hears whether they all passed (§4.3). */
  #settled(threadId: ThreadId, tree: string | null): void {
    if (this.#a.closed || tree === null) return;
    checkSetPassed(this.#a, this.defs, threadId, tree).then(
      (passed) => {
        if (passed !== null && !this.#a.closed) this.#a.host.checksSettled(threadId, passed);
      },
      (err) => this.#a.log(`checks on ${threadId}: couldn't report them settled`, err),
    );
  }

  /** The tree the turn left: its end snapshot, else what's on disk now. */
  async #tree(e: engine.TurnEndedEvent): Promise<string | null> {
    if (e.endSnapshotId) {
      const row = await this.#a.store.get<{ tree: string }>(
        "SELECT tree FROM snapshots WHERE id = ?",
        [e.endSnapshotId],
      );
      if (row) return row.tree;
    }
    return this.runs.prepareRun({ threadId: e.threadId });
  }
}
