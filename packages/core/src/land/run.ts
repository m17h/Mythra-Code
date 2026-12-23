// The Land job (protocol.md §6 "Land"), after `land.start` claimed the attempt: its Git-op lease
// held and `Thread.land` in `checking`. Every move is a compare-and-set that re-reads what it moved,
// and each state is committed before the next side effect starts, so recover.ts can tell from Git
// how far a Land got that the engine died in.
//
// merge: the plan, in memory (a conflict stops here with nothing changed) → the commit that lands
//   (the kept commit, or a merge of the target into it, which the attempt's branch fast-forwards
//   to) → the project's checks on exactly that tree → the target fast-forwards to it → the plan
//   item's tick, when asked for (plans/tick.ts) → cleanup.
// pr: the remote base, fetched into a private ref → the same plan, commit and checks → the push
//   (its intent recorded first; an exact lease; never retried) → the pull request (intent first;
//   gh's "already exists" is reused) → `prOpen`. `land.refresh` (refresh.ts) takes it from there.
import {
  commitTree,
  createPullRequest,
  fastForwardCheckout,
  fetchBranch,
  findPullRequest,
  GhError,
  isGitError,
  type LandPlan,
  planLand,
  pushBranch,
  remoteBranchTip,
  resolveCommit,
  treeOf,
} from "@mythra/git";
import type { Checkout, LandRecord, ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { EngineError } from "../engine/errors.ts";
import { acquireGitOp } from "../engine/git-ops.ts";
import { tickAfterLand } from "../plans/tick.ts";
import { advanceBranch, checkoutAt, folderOfBranch } from "./branch.ts";
import { type Cleanup, type CleanupTarget, cleanUp } from "./cleanup.ts";
import { ACTIVE_LAND, type Landable, landable, prFacts } from "./facts.ts";
import { commitMine, withMineAside } from "./mine.ts";
import {
  type LandPatch,
  LandStop,
  landNotice,
  patchLand,
  releaseLand,
  whyStopped,
} from "./record.ts";
import { landWords } from "./words.ts";

/** The Lands running per engine, so its close can wait for them (`drainLands`). */
const running = new WeakMap<EngineCore, Set<Promise<void>>>();
/** Engines that are closing: their Lands stop at the next step. */
const closing = new WeakSet<EngineCore>();

/** Runs a claimed Land in the background; its outcome is `Thread.land` and a notice. */
export function launchLand(core: EngineCore, threadId: ThreadId, landId: string): void {
  const jobs = running.get(core) ?? new Set<Promise<void>>();
  running.set(core, jobs);
  const job = runLand(core, threadId, landId).catch((err) =>
    core.log(`land ${landId} failed`, err),
  );
  jobs.add(job);
  void job.finally(() => jobs.delete(job));
}

/**
 * Engine close: each running Land stops at its next step (`interrupted`), and this waits for them.
 * What was already under way (a push, a check) finishes, or is stopped with the checks. A drain
 * that waits (lifecycle.md E7) lets a Land finish instead, as it does a turn: it counts as work.
 */
export async function drainLands(core: EngineCore): Promise<void> {
  closing.add(core);
  await Promise.all([...(running.get(core) ?? [])]);
}

function stopping(core: EngineCore): boolean {
  return closing.has(core) || core.state === "stopped";
}

async function runLand(core: EngineCore, threadId: ThreadId, landId: string): Promise<void> {
  const job = await LandJob.load(core, threadId, landId);
  if (!job) return;
  await job.run();
}

export class LandJob {
  readonly core: EngineCore;
  readonly x: Landable;
  land: LandRecord;
  /** The target folder's checkout, while Land holds its lease too. */
  #folder: Checkout | null = null;
  /** What became of the user's own changes, for the last notice. */
  said = "";

  constructor(core: EngineCore, x: Landable, land: LandRecord) {
    this.core = core;
    this.x = x;
    this.land = land;
  }

  /**
   * The thread's Land `landId` while it is still running, with its attempt. One whose attempt
   * changed under the claim is settled `failed` here, its lease freed.
   */
  static async load(core: EngineCore, threadId: ThreadId, landId: string): Promise<LandJob | null> {
    const r = await core.actor(threadId).step(async (s) => {
      const land = s.thread.land;
      if (land?.id !== landId || !ACTIVE_LAND.has(land.state)) return null;
      try {
        return new LandJob(core, landable(s.view), land);
      } catch (err) {
        const why = whyStopped(err);
        patchLand(s, landId, { state: "failed", step: null, error: why });
        landNotice(s, landWords.failed(why));
        if (s.view.checkout) await releaseLand(core, s, s.view.checkout);
        return null;
      }
    });
    return r.value;
  }

  /** The Land, start to end: whatever stops it is settled as `failed` with the reason. */
  async run(): Promise<void> {
    try {
      if (this.land.mode === "merge") await this.merge();
      else await this.pullRequest();
    } catch (err) {
      if (stopping(this.core)) {
        await this.stop({ state: "interrupted" }, landWords.interrupted);
        return;
      }
      await this.fail(err);
    }
  }

  /** Settled as `failed` with the reason, and the Git lock when one was in the way. */
  fail(err: unknown): Promise<void> {
    const why = whyStopped(err);
    const lock = isGitError(err, "index-locked") ? (err.lockFile ?? undefined) : undefined;
    return this.stop({ state: "failed", error: why, lock }, landWords.failed(why));
  }

  /** Before each step that changes something: a closing engine stops the Land here. */
  ready(): void {
    if (stopping(this.core)) throw new LandStop(landWords.interrupted);
  }

  get git() {
    return this.core.ports.land.git;
  }

  async update(patch: LandPatch, notice?: string): Promise<void> {
    const r = await this.core.actor(this.x.view.thread.id).step((s) => {
      const next = patchLand(s, this.land.id, patch);
      if (next && notice) landNotice(s, notice);
      return next;
    });
    if (!r.value) throw new LandStop("This Land was replaced by another.");
    this.land = r.value;
  }

  /** The end: the final state and its notice, and every lease Land took, freed in one step. */
  async stop(patch: LandPatch, notice: string): Promise<void> {
    const folder = this.#folder;
    this.#folder = null;
    await this.core.actor(this.x.view.thread.id).step(async (s) => {
      const next = patchLand(s, this.land.id, { step: null, ...patch });
      if (!next) return;
      this.land = next;
      landNotice(s, this.said ? `${notice} ${this.said}` : notice, patch.lock);
      await releaseLand(this.core, s, this.x.checkout);
      if (folder) await releaseLand(this.core, s, folder);
    });
  }

  async merge(): Promise<void> {
    const { repo, branch } = this.x;
    const target = this.land.target;
    if (this.land.mine?.as === "commit") await commitMine(this, this.land.mine.message);
    const tip = await resolveCommit(this.git, repo, `refs/heads/${target}`).catch(() => null);
    if (!tip) throw new LandStop(`Your branch ${target} is gone.`);
    const plan = await planLand(this.git, repo, { target: tip, source: this.land.source });
    if (plan.conflicts.length > 0) {
      const conflicts = plan.conflicts;
      const said = landWords.conflict(target, conflicts, this.land.mineCommit !== undefined);
      await this.stop({ state: "conflict", conflicts }, said);
      return;
    }
    const into = { into: { ref: `refs/heads/${target}`, name: target } };
    if (plan.kind === "upToDate") {
      await this.tickPlan(tip);
      const done = await this.cleanup(into);
      const patch = { state: "landed" as const, commit: tip, inventory: done.inventory };
      await this.stop(patch, landWords.alreadyIn(target, done.cleaned));
      return;
    }
    const message = `Merge branch '${branch}' into ${target}`;
    const commit = await this.landing(plan, [tip, this.land.source], message);
    if (!(await this.checks(commit, plan.kind === "merge" ? target : null))) return;
    this.ready();
    await this.update({ state: "landing", step: "merge" });
    await this.moveBranch(target, tip, commit);
    await this.tickPlan(commit);
    const done = await this.cleanup(into);
    const patch = { state: "landed" as const, inventory: done.inventory };
    await this.stop(patch, landWords.landed(target, commit, done.cleaned));
  }

  async pullRequest(): Promise<void> {
    const { repo, branch } = this.x;
    const pr = await prFacts(this.core, repo, this.land.target);
    if (!pr.available || !pr.repo || !pr.remote || !pr.base) {
      throw new LandStop(pr.reason ?? landWords.noRemote);
    }
    const { remote, base } = pr;
    const remoteTip = await fetchBranch(this.git, repo, { remote, branch: base });
    if (!remoteTip) throw new LandStop(landWords.noRemoteBase(remote, base));
    const name = `${remote}/${base}`;
    const plan = await planLand(this.git, repo, { target: remoteTip, source: this.land.source });
    if (plan.conflicts.length > 0) {
      const conflicts = plan.conflicts;
      await this.stop({ state: "conflict", conflicts }, landWords.conflict(name, conflicts));
      return;
    }
    if (plan.kind === "upToDate") throw new LandStop(landWords.upToDate(name));
    const commit = await this.landing(
      plan,
      [this.land.source, remoteTip],
      `Merge ${name} into ${branch}`,
    );
    if (!(await this.checks(commit, plan.kind === "merge" ? name : null))) return;

    this.ready();
    await this.update({ state: "landing", step: "push" });
    const expected = await remoteBranchTip(this.git, repo, { remote, branch });
    // The intent is committed before the push, so a crash can't make it run twice unseen.
    await this.update({ push: { remote, branch, state: "intent" } });
    const pushed = await pushBranch(this.git, repo, { remote, branch, commit, expected });
    if (pushed !== "pushed") {
      // `rejected`: the remote moved and nothing was pushed. `unknown`: only a look can tell.
      const unknown = pushed === "unknown";
      const error = unknown
        ? landWords.pushUnknown(remote)
        : landWords.pushRejected(remote, branch);
      const push = unknown ? { remote, branch, state: "unknown" as const } : undefined;
      await this.stop({ state: "failed", error, push }, landWords.failed(error));
      return;
    }
    await this.update({ push: { remote, branch, state: "pushed" }, step: "pullRequest" });

    const repoName = `${pr.repo.owner}/${pr.repo.name}`;
    const gh = this.core.ports.land.gh;
    const open = await findPullRequest(gh, repo, { repo: pr.repo, head: branch, base });
    let opened = open?.state === "OPEN" ? { ...open, existed: true } : null;
    if (!opened) {
      this.ready();
      await this.update({ pr: { state: "intent", repo: repoName, base } });
      const { title, body } = await this.message();
      try {
        opened = await createPullRequest(gh, repo, {
          repo: pr.repo,
          head: branch,
          base,
          title,
          body,
        });
      } catch (err) {
        // A timeout may have opened it: only a later look can tell (never a second create).
        const unknown = err instanceof GhError && err.code === "timeout";
        const error = unknown ? landWords.prUnknown : whyStopped(err);
        const pr = unknown ? { state: "unknown" as const, repo: repoName, base } : undefined;
        await this.stop({ state: "failed", error, pr }, landWords.failed(error));
        return;
      }
    }
    const done = {
      state: "open" as const,
      repo: repoName,
      base,
      url: opened.url,
      number: opened.number,
    };
    await this.stop(
      { state: "prOpen", pr: done },
      landWords.prOpened(opened.number, name, opened.existed),
    );
  }

  /** The commit that lands: the source itself, or a merge the attempt's branch moves to. */
  async landing(plan: LandPlan, parents: string[], message: string): Promise<string> {
    if (plan.kind !== "merge" || !plan.tree) return this.land.source;
    const commit = await commitTree(this.git, this.x.repo, { tree: plan.tree, parents, message });
    await this.update({ step: "merge", commit });
    await fastForwardCheckout(this.git, {
      cwd: this.x.checkout.path,
      from: this.land.source,
      to: commit,
      message: "mythra: land",
    });
    return commit;
  }

  /** The project's approved checks on exactly what lands; false once a failure stopped Land. */
  async checks(commit: string, merged: string | null): Promise<boolean> {
    await this.update({ state: "checking", step: "checks", commit });
    const run = this.core.ports.features.checks.landChecks;
    const tree = await treeOf(this.git, this.x.repo, commit);
    const results = run ? await run({ threadId: this.x.view.thread.id, tree }) : [];
    const failed = results.filter((r) => r.status !== "passed").map((r) => r.name);
    const checks = { total: results.length, failed };
    if (results.some((r) => r.status === "cancelled")) {
      // Stopped (the engine stopping, or by hand): not a verdict on what lands.
      await this.stop({ state: "interrupted", checks }, landWords.checksStopped);
      return false;
    }
    if (failed.length === 0) {
      await this.update({ checks });
      return true;
    }
    await this.stop({ state: "checksFailed", checks }, landWords.checksFailed(failed, merged));
    return false;
  }

  /**
   * Fast-forwards the local branch `target` from `from` to `to`: in the folder where it's checked
   * out (refused while a turn works there; local changes in the way refuse it with nothing
   * changed, unless the user chose to set those aside), or as a ref when no folder has it.
   */
  async moveBranch(target: string, from: string, to: string): Promise<void> {
    const { repo } = this.x;
    const folder = await folderOfBranch(this.git, repo, target);
    try {
      if (folder) await this.takeFolder(folder, target);
      const message = `mythra: land ${this.x.branch}`;
      const around =
        folder && this.land.mine?.as === "setAside"
          ? (move: () => Promise<void>) => withMineAside(this, { folder, from, to }, move)
          : null;
      const o = { branch: target, folder, from, to, message, ...(around ? { around } : {}) };
      await advanceBranch(this.git, repo, o);
    } catch (err) {
      if (isGitError(err, "dirty")) {
        const path = /'([^']+)'/.exec(err.stderr)?.[1] ?? "local changes";
        const merge = this.land.mode === "merge";
        const dirty = merge ? landWords.targetDirtyNow : landWords.targetDirty;
        throw new LandStop(dirty(target, path));
      }
      if (isGitError(err, "head-moved")) throw new LandStop(landWords.targetMoved(target));
      throw err;
    }
  }

  /**
   * The folder where the target is checked out (usually the project folder): Land's Git-op lease is
   * taken on it when a thread uses it, so none starts meanwhile. Refused while a turn, its
   * sub-agents (their group holds the lease), a check or another Git op works there.
   */
  async takeFolder(path: string, target: string): Promise<void> {
    const identity = await this.core.ports.git.realPath(path);
    if (identity === this.x.checkout.identity || identity === this.#folder?.identity) return;
    const store = this.core.store;
    await this.core.actor(this.x.view.thread.id).step(async (s) => {
      const c = await checkoutAt(store, identity);
      if (!c) return;
      try {
        await acquireGitOp(s, store, c, "land", this.land.id);
      } catch (err) {
        if (err instanceof EngineError) throw new LandStop(landWords.folderBusy(target));
        throw err;
      }
      this.#folder = c;
    });
  }

  /** Frees that folder again, before the end: nothing of Land's happens there while the checks run. */
  async leaveFolder(): Promise<void> {
    const folder = this.#folder;
    this.#folder = null;
    if (!folder) return;
    await this.core.actor(this.x.view.thread.id).step((s) => releaseLand(this.core, s, folder));
  }

  /**
   * The plan item this task does, ticked with its work when the user asked for that (M5.4). The
   * folder is Land's already, unless the work was there before and the branch didn't move.
   */
  async tickPlan(commit: string): Promise<void> {
    if (!this.land.tickPlan) return;
    const { id: threadId, taskId } = this.x.view.thread;
    const { target: branch } = this.land;
    await tickAfterLand(this.core, { taskId, threadId, branch, commit }, (folder) =>
      this.takeFolder(folder, branch).then(
        () => true,
        (err) => {
          if (err instanceof LandStop) return false;
          throw err;
        },
      ),
    );
  }

  /** Cleanup and the retention inventory. */
  async cleanup(t: CleanupTarget): Promise<Cleanup> {
    await this.update({ step: "cleanup" });
    return cleanUp(this.core, this.x, t);
  }

  /** A pull request's title and body: the kept commit's message. */
  async message(): Promise<{ title: string; body: string }> {
    const text = await this.git.text(["show", "-s", "--format=%B", this.land.source], {
      cwd: this.x.repo,
    });
    const [title = "", ...rest] = text.trim().split("\n");
    return { title: title.slice(0, 256) || this.x.branch, body: rest.join("\n").trim() };
  }
}
