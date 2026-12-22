// Second opinions (lifecycle.md §9.6, protocol.md §5.4b, PLAN.md M4.7): an agent of another provider
// reads the changes a Receipt describes and says what it would fix. Only the user starts one, and
// nothing here starts one again: not a failure, not a restart.
//
// The reviewer can only read. It gets a throwaway copy of the Receipt's files and a session of its
// own in the provider's read-only mode, and a review in which a file changed anyway fails.
// `reduceReview` ends a run, and the first event wins.
import { engine, lifecycle } from "@mythra/core";
import { DisposableTrees, type Git, hashTree } from "@mythra/git";
import {
  MAIN_ACCOUNT,
  type ProviderInfo,
  type ReviewRun,
  type ReviewRunId,
} from "@mythra/protocol";
import type { TokenUsage } from "@mythra/provider-kit";
import type { PricingTable } from "@mythra/usage";
import { type Attached, EngineError, loadThread, notFound, type Tx } from "./base.ts";
import { latestReceipt, snapshotOf } from "./repro-scripts.ts";
import { type Reviewed, reviewBrief } from "./second-opinion-brief.ts";
import { reviewFiles } from "./second-opinion-copy.ts";
import { readReply } from "./second-opinion-reply.ts";
import {
  insertReview,
  loadReview,
  placeFinding,
  putReview,
  putUsage,
  runningReviews,
  usageOf,
} from "./second-opinion-rows.ts";
import { Reviewer } from "./second-opinion-session.ts";
import type { UsageFeature } from "./usage.ts";

export interface SecondOpinionOptions {
  git: Git;
  /**
   * Where the copies go; nothing else may use it. Beside the state folder, never inside it, or a
   * sandboxed reviewer couldn't start a command there. quirk: CODEX-056
   */
  copiesDir: string;
  usage: Pick<
    UsageFeature,
    "accountAtLimit" | "providerTurnEnded" | "reachedBudgetId" | "usageRecorded"
  >;
  pricing: () => PricingTable;
  /** Default: `T_review`. */
  timeoutMs?: number | undefined;
}

interface StartArgs {
  threadId: string;
  receiptId: string;
  provider: ProviderInfo["id"];
  model: string;
  effort?: string | null;
  account?: string;
  billing: ReviewRun["billing"];
}

interface Job {
  readonly run: ReviewRun;
  readonly what: Omit<Reviewed, "held">;
  /** The commit the Receipt's files were captured on. */
  readonly head: string;
  /** The provider's read-only mode. */
  readonly mode: string;
  readonly projectId: string;
  readonly reviewer: Reviewer;
  readonly abort: AbortController;
  state: lifecycle.ReviewState;
  /** The copy it works in, once there is one. */
  dir: string;
  /** Settles once the run's last row is written. */
  saved: Promise<void>;
}

/** How long an engine stop waits for copies to go; the next start removes the rest. */
const CLOSE_MS = 2000;

/** Why O1 refused, by the rejection's detail or code. */
const REFUSED: Record<string, string> = {
  FORBIDDEN: "Only the user can ask for a second opinion.",
  child: "A sub-agent's work is part of the thread that started it.",
  discarded: "This attempt was discarded.",
  newReceipt: "A newer Receipt just came in. Ask for a second opinion on that one.",
  noChanges: "This Receipt lists no changed files, so there's nothing to review.",
  noTree: "The files this Receipt describes aren't kept any more.",
  reviewRunning: "A second opinion on this attempt is already running.",
  sameProvider: "A second opinion comes from another provider than the one that did the work.",
  PROVIDER_UNAVAILABLE: "That agent isn't ready to run. Check it in Settings.",
  CAPABILITY_UNSUPPORTED: "That agent has no read-only mode, so it can't review.",
  BILLING_AMBIGUOUS: "Who pays for this review changed since it was shown. Look again, then start.",
  atLimit: "That account is at its plan limit. Pick another one, or wait until it resets.",
  SPENDING_LIMIT_REACHED: "A spending limit is reached, so paid runs are paused.",
};

export class SecondOpinions {
  readonly #a: Attached;
  readonly #o: SecondOpinionOptions;
  readonly #copies: DisposableTrees;
  /** Running, until the session is closed and the copy is gone. */
  readonly #jobs = new Map<string, Job>();
  readonly #working = new Set<Promise<void>>();

  constructor(a: Attached, o: SecondOpinionOptions) {
    this.#a = a;
    this.#o = o;
    this.#copies = new DisposableTrees(o.git, o.copiesDir);
  }

  activeWork(): number {
    return this.#jobs.size;
  }

  command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    return call.method === "review.start" ? this.#start(call, tx) : this.#cancel(call, tx);
  }

  /** O5: what ran when the engine stopped has failed. Its copies go in the background. */
  async recover(): Promise<void> {
    this.#track(this.#sweep());
    const left = await runningReviews(this.#a.store);
    if (left.length === 0) return;
    const step = lifecycle.reduceReview({ status: "running" }, { type: "engineStopped" });
    await this.#a.write((tx, at) => {
      for (const run of left) if (step.ok) putReview(tx, { ...run, ...step.state, endedAt: at });
    });
  }

  async close(): Promise<void> {
    for (const job of this.#jobs.values()) this.#step(job, { type: "engineStopped" });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(done, CLOSE_MS);
    });
    await Promise.race([Promise.all(this.#working), late]);
    clearTimeout(timer);
  }

  /** O1. It runs on the global lane, so two starts can't both find nothing running. */
  async #start(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as StartArgs;
    const { store, host } = this.#a;
    const { usage } = this.#o;
    const { thread, project } = await loadThread(store, a.threadId);
    const receipt = await latestReceipt(store, thread.id);
    if (!receipt) throw notFound("receipt", a.receiptId);
    const own = await snapshotOf(store, receipt.snapshotId);
    const base = await snapshotOf(store, receipt.baseSnapshotId);
    const running = await runningReviews(store, thread.id);
    const { account, billing, mode, ready } = this.#signIn(a);
    const budgetId = usage.reachedBudgetId({ billing, threadId: thread.id });
    const step = lifecycle.startReview({
      byUser: call.principal.kind !== "agent",
      attempt: {
        provider: receipt.provider,
        child: thread.lineage.kind === "child",
        discarded: thread.review === "discarded",
        newestReceipt: receipt.id === a.receiptId,
        changedFiles: receipt.stats.files > 0,
        filesKept: own !== null && base !== null,
        underReview: running.length > 0,
      },
      reviewer: {
        provider: a.provider,
        ready,
        readOnlyMode: mode !== null,
        billing,
        atPlanLimit: usage.accountAtLimit(a.provider, account),
        spendingLimitReached: budgetId !== null,
      },
      shownBilling: a.billing,
    });
    if (!step.ok) throw refusal(step.rejection, { provider: a.provider, budgetId });
    if (!own || !base || !mode) throw new Error("a review can't start without its files and mode");

    const run: ReviewRun = {
      id: host.ports.ids.next("ReviewRunId"),
      taskId: thread.taskId,
      attemptThreadId: thread.id,
      receiptId: receipt.id,
      tree: own.tree,
      provider: a.provider,
      model: a.model,
      effort: a.effort ?? null,
      ...(account === MAIN_ACCOUNT ? {} : { account }),
      billing,
      status: "running",
      refused: 0,
      startedAt: call.at,
    };
    insertReview(tx, run);
    const job: Job = {
      run,
      what: { receipt, repo: project.path, base: base.tree },
      head: own.head,
      mode,
      projectId: project.id,
      reviewer: new Reviewer((tokens) => this.#used(run, project.id, tokens)),
      abort: new AbortController(),
      state: step.state,
      dir: "",
      saved: Promise.resolve(),
    };
    tx.afterCommit(() => {
      if (this.#a.closed) return; // the row stays running, and the next start ends it (O5)
      this.#jobs.set(run.id, job);
      this.#track(this.#work(job).finally(() => this.#jobs.delete(run.id)));
    });
    return { reviewRunId: run.id };
  }

  /** O4. A review that already ended is left as it is. */
  async #cancel(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { reviewRunId } = call.args as { reviewRunId: ReviewRunId };
    const run = await loadReview(this.#a.store, reviewRunId);
    if (!run) throw notFound("review", reviewRunId);
    if (run.status !== "running") return {};
    const job = this.#jobs.get(run.id);
    if (job) tx.afterCommit(() => this.#step(job, { type: "cancel" }));
    // Running in the database but not in this engine: nothing works on it any more.
    else putReview(tx, { ...run, status: "cancelled", endedAt: call.at });
    return {};
  }

  /** What the provider and the chosen sign-in are now. */
  #signIn(a: StartArgs) {
    const { providers } = this.#a.host.ports;
    const info = providers.info(a.provider);
    const account = a.account ?? providers.accounts?.defaultOf(a.provider) ?? MAIN_ACCOUNT;
    // An account that was removed is never swapped for another.
    const signIn = info?.accounts ? info.accounts.find((x) => x.id === account) : info;
    return {
      account,
      ready: signIn?.status === "ready",
      billing: signIn?.auth.billing ?? ("unknown" as const),
      mode: info?.capabilities.permissionModes.find((m) => m.level === "readOnly")?.id ?? null,
    };
  }

  /** The whole review. Whatever goes wrong ends the run; nothing is tried twice (I-O1). */
  async #work(job: Job): Promise<void> {
    const { run, what, reviewer, abort } = job;
    const { git } = this.#o;
    const limit = this.#o.timeoutMs ?? lifecycle.TIMERS.T_review;
    const timer = setTimeout(() => this.#step(job, { type: "timer", name: "T_review" }), limit);
    try {
      // What an earlier review couldn't delete yet, before one more copy.
      await this.#sweep();
      const { tree, held } = await reviewFiles(git, what.repo, what.base, run.tree);
      await this.#copies.use(
        { repo: what.repo, head: job.head, tree },
        async (dir) => {
          job.dir = dir;
          const text = await reviewBrief(this.#a.store, git, { ...what, held }, abort.signal);
          const failure =
            (await reviewer.ask(run, () => this.#open(job, dir), text)) ??
            (await this.#changed(tree, dir));
          this.#step(job, failure ? { type: "failed", error: failure } : { type: "answered" });
        },
        {
          signal: abort.signal,
          onLeft: (err) => this.#a.log(`the copy for review ${run.id} is still there`, err),
        },
      );
    } catch (err) {
      if (job.state.status === "running") {
        this.#a.log(`review ${run.id} failed`, err);
        const why = err instanceof Error ? err.message : String(err);
        const error = job.dir ? why : `Couldn't copy the files to review, so nothing ran. ${why}`;
        this.#step(job, { type: "failed", error });
      }
    } finally {
      clearTimeout(timer);
      if (reviewer.sent) this.#o.usage.providerTurnEnded(run.provider, run.account);
      await job.saved;
    }
  }

  #open({ run, mode }: Job, dir: string): Promise<engine.OpenedSession> {
    const { billing } = run;
    return this.#a.host.ports.providers.open({
      provider: run.provider,
      model: run.model,
      effort: run.effort,
      permissionMode: mode,
      readsOnly: true,
      cwd: dir,
      // No thread, so none of Mythra's agent tools, and a history that nobody keeps.
      generation: 0,
      ephemeral: true,
      ...(billing === "subscription" || billing === "apiKey" ? { billing } : {}),
      ...(run.account ? { account: run.account } : {}),
      onSessionEvent: () => {},
    });
  }

  /** The copy hashed again: whatever the reviewer's provider let through shows here (I-O2). */
  async #changed(tree: string, dir: string): Promise<string | null> {
    const now = await hashTree(this.#o.git, dir);
    return now === tree ? null : "Files changed in the reviewer's copy, which may only be read.";
  }

  /** One event. The one that ends the run saves it; any later one changes nothing. */
  #step(job: Job, e: lifecycle.ReviewEvent): void {
    if (job.state.status !== "running") return;
    const step = lifecycle.reduceReview(job.state, e);
    if (!step.ok) return;
    job.state = step.state;
    const { run, reviewer } = job;
    const effects = new Set(step.effects.map((x) => x.type));
    if (effects.has("closeReviewer")) {
      job.abort.abort();
      reviewer.close().catch((err) => this.#a.log(`review ${run.id} didn't close`, err));
    }
    job.saved = this.#save(job, effects.has("keepFindings")).catch((err) =>
      this.#a.log(`review ${run.id} wasn't saved`, err),
    );
  }

  /** The run's last row, with what it found. */
  async #save(job: Job, keepFindings: boolean): Promise<void> {
    const { run, state, reviewer, projectId, dir } = job;
    const reply = keepFindings ? readReply(reviewer.messages, dir) : null;
    const found: engine.LocatedFinding[] = [];
    for (const f of reply?.findings ?? []) found.push(await placeFinding(this.#a, run, f));
    const { refused, tokens } = reviewer;
    await this.#a.write((tx, at) => {
      // A millisecond apart: what lists them goes by time last, so they stay in its own order.
      found.forEach((f, i) => {
        engine.addFinding(this.#a.host, tx, f, new Date(Date.parse(at) + i).toISOString());
      });
      putReview(tx, {
        ...run,
        ...state,
        ...(reply?.summary ? { summary: reply.summary } : {}),
        ...(reply?.raw ? { rawText: reply.raw } : {}),
        refused,
        ...(tokens ? { usage: usageOf(run, projectId, tokens, at, this.#o.pricing()) } : {}),
        endedAt: at,
      });
    });
  }

  /** What it used counts as soon as its provider says so, whatever becomes of the review or the engine. */
  #used(run: ReviewRun, projectId: string, tokens: TokenUsage): void {
    const counted = this.#a.write((tx, at) => {
      putUsage(tx, run, projectId, tokens, at);
      tx.afterCommit(() => this.#o.usage.usageRecorded());
    });
    this.#track(counted);
  }

  /** Never rejects, so `close` waits for all of it. */
  #track(work: Promise<void>): void {
    const p: Promise<void> = work
      .catch((err) => this.#a.log("a review left something undone", err))
      .finally(() => this.#working.delete(p));
    this.#working.add(p);
  }

  async #sweep(): Promise<void> {
    for (const err of await this.#copies.sweep()) {
      this.#a.log("an earlier review's copy is still there", err);
    }
  }
}

function refusal(
  r: lifecycle.Rejection,
  o: { provider: ProviderInfo["id"]; budgetId: string | null },
): engine.EngineError {
  const code = r.code as engine.EngineError["code"];
  const details: Partial<Record<typeof code, object>> = {
    INVALID_STATE: { state: r.detail ?? r.from },
    PROVIDER_UNAVAILABLE: { provider: o.provider },
    SPENDING_LIMIT_REACHED: o.budgetId ? { budgetId: o.budgetId } : {},
  };
  const message = REFUSED[r.detail ?? r.code] ?? "This review can't start now.";
  return new EngineError(code, message, details[code] ? { details: details[code] } : {});
}
