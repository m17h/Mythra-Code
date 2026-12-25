// Land (decisions/0010, protocol.md §6 "Land"): which kept attempt can land, where ("my branch" is
// the one its task started from, whatever is checked out in the project folder by now), and what Git and
// GitHub say about it right now. Reads
// only: nothing here writes a file, a ref or a row.
import {
  betweenCommits,
  type GitHubRepo,
  type LandPlan,
  locateHead,
  type OwnChanges,
  ownChanges,
  planLand,
  readHead,
  readStatus,
  remoteUrl,
  resolveCommit,
  shortBranch,
  splitNul,
  upstreamOf,
} from "@mythra/git";
import type { Checkout, LandChoice, LandPreview, LandRecord, ThreadId } from "@mythra/protocol";
import { isResolved } from "../engine/binding.ts";
import type { EngineCore } from "../engine/core.ts";
import { EngineError, invalidState, notFound } from "../engine/errors.ts";
import { heldByOwnGroup, leaseState, loadLeaseRow } from "../engine/leases.ts";
import { loadTask } from "../engine/rows.ts";
import { loadView, type ThreadView } from "../engine/view.ts";
import { approvedChecks } from "../evidence/checks.ts";
import { tickFacts } from "../plans/tick-facts.ts";
import { gitHubRepoAt } from "../remotes/status.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import { BUSY_TEXT } from "../undo/plan.ts";
import { folderOfBranch } from "./branch.ts";
import { type PullTools, pullTools } from "./pulls.ts";
import { landWords } from "./words.ts";

type DiffStats = LandPreview["patchStat"];

/** A Land that is still working; only one runs per attempt. */
export const ACTIVE_LAND: ReadonlySet<LandRecord["state"]> = new Set(["checking", "landing"]);

export interface Landable {
  view: ThreadView;
  /** The attempt's worktree. */
  checkout: Checkout;
  /** Its branch, `mythra/<slug>`. */
  branch: string;
  /** The project folder: the repository Land works in. */
  repo: string;
}

/** The kept attempt in its own worktree that Land works on, or why there isn't one. */
export function landable(v: ThreadView): Landable {
  const t = v.thread;
  const c = v.checkout;
  if (t.state !== "open") throw invalidState(t.state, landWords.notOpen);
  if (t.lineage.kind === "child") throw invalidState("child", landWords.child);
  if (v.project.kind !== "git" || !c || c.kind === "conversationOnly") {
    throw new EngineError("NOT_GIT", "Land needs a Git project.");
  }
  if (c.kind !== "worktree" || !c.branch) throw invalidState("notWorktree", landWords.notWorktree);
  if (c.removedAt) throw invalidState("checkoutRemoved", landWords.removed);
  if (!isResolved(c)) throw invalidState(c.setup, landWords.notReady);
  if (t.review !== "kept" || !t.keptCommit) throw invalidState("notKept", landWords.notKept);
  return { view: v, checkout: c, branch: c.branch, repo: v.project.path };
}

export interface LandFacts {
  /** The attempt's HEAD now. */
  head: string | null;
  /** Its uncommitted paths. */
  dirty: string[];
  /** "My branch", or null when the task has none and the project folder is detached. */
  target: string | null;
  /** Null when that branch is gone. */
  targetTip: string | null;
  /** Landing HEAD on the target, worked out in memory; null without both. */
  plan: LandPlan | null;
  stats: DiffStats;
  /** The user's own uncommitted changes where the target is checked out; null when a merge moves no folder. */
  mine: OwnChanges | null;
}

const NO_STATS: DiffStats = { files: 0, insertions: 0, deletions: 0, binary: 0 };

export async function landFacts(core: EngineCore, x: Landable): Promise<LandFacts> {
  const git = core.ports.land.git;
  const [task, head, status, mine] = await Promise.all([
    loadTask(core.store, x.view.thread.taskId),
    readHead(git, x.checkout.path),
    readStatus(git, x.checkout.path),
    locateHead(git, x.repo),
  ]);
  const current = shortBranch(mine.branch);
  const target = task?.baseBranch ?? current;
  const targetTip =
    target === null
      ? null
      : target === current
        ? mine.head
        : await resolveCommit(git, x.repo, `refs/heads/${target}`).catch(() => null);
  const plan =
    head && targetTip ? await planLand(git, x.repo, { target: targetTip, source: head }) : null;
  const moves =
    plan?.tree && plan.kind !== "upToDate" ? { head: plan.target, to: plan.tree } : null;
  // Only the folder that has the target checked out moves with it.
  const folder =
    !moves || !target
      ? null
      : target === current
        ? x.repo
        : await folderOfBranch(git, x.repo, target);
  const [stats, own] = await Promise.all([
    plan ? patchStats(core, x.repo, plan) : NO_STATS,
    moves && folder ? ownChanges(git, folder, moves) : null,
  ]);
  return { head, dirty: status.map((e) => e.path), target, targetTip, plan, stats, mine: own };
}

/** Whether "Merge into my branch" can run, whatever the user chooses for their own changes. */
export function mergeChoice(f: LandFacts): LandChoice {
  const stuck = f.mine?.stuck;
  const reason = !f.target
    ? landWords.detached
    : !f.targetTip
      ? landWords.targetGone(f.target)
      : f.plan?.kind === "upToDate"
        ? landWords.upToDate(f.target)
        : stuck
          ? stuck.as === "merging"
            ? landWords.mineMerging
            : landWords.mineRepository(stuck.path)
          : null;
  return { available: reason === null, reason };
}

/** Whether the user's changes in the way can be committed: a file Git ignores may hold a secret. */
export function commitChoice(own: OwnChanges): LandChoice {
  const ignored = own.inTheWay.filter((c) => c.kind === "ignored").map((c) => c.path);
  const reason = ignored.length > 0 ? landWords.mineIgnored(ignored) : null;
  return { available: reason === null, reason };
}

/** What the attempt changes since it and the target parted (binary files counted apart). */
function patchStats(core: EngineCore, cwd: string, plan: LandPlan): Promise<DiffStats> {
  const { target, source } = plan;
  return betweenCommits(cwd, "patchStats", [target, source], () =>
    countPatch(core, cwd, plan),
  ).catch(() => NO_STATS);
}

async function countPatch(core: EngineCore, cwd: string, plan: LandPlan): Promise<DiffStats> {
  const git = core.ports.land.git;
  const base = (await git.text(["merge-base", plan.target, plan.source], { cwd })).trim();
  const r = await git.run(
    [
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      base,
      plan.source,
    ],
    { cwd },
  );
  const s = { ...NO_STATS };
  for (const rec of splitNul(r.stdout)) {
    const [added, deleted] = rec.toString("utf8").split("\t");
    s.files++;
    if (added === "-") s.binary++;
    else {
      s.insertions += Number(added) || 0;
      s.deletions += Number(deleted) || 0;
    }
  }
  return s;
}

export interface PrFacts {
  /** Who opens it; null, with the reason, when nobody can. */
  tools: Extract<PullTools, { via: string }> | null;
  reason: string | null;
  /** Signing in to GitHub in Mythra is what's missing. */
  signIn: boolean;
  repo: GitHubRepo | null;
  remote: string | null;
  /** The pull request's base: the target's upstream branch on the remote. */
  base: string | null;
}

/** Whether "Push and open a pull request" can run: a GitHub remote, and a sign-in for it. */
export async function prFacts(
  core: EngineCore,
  repoPath: string,
  target: string | null,
): Promise<PrFacts> {
  const { git } = core.ports.land;
  const none = { tools: null, signIn: false, repo: null, remote: null, base: null };
  if (!target) return { ...none, reason: landWords.detached };
  const up = await upstreamOf(git, repoPath, target);
  if (!up) return { ...none, reason: landWords.noRemote };
  const repo = gitHubRepoAt(git, await remoteUrl(git, repoPath, up.remote));
  const where = { remote: up.remote, base: up.branch };
  if (!repo) return { ...none, ...where, reason: landWords.notGitHub(up.remote) };
  const tools = await pullTools(core, repoPath, repo);
  return tools.pulls
    ? { tools, reason: null, signIn: false, repo, ...where }
    : { tools: null, reason: tools.reason, signIn: tools.signIn, repo, ...where };
}

/**
 * Why Land can't start now. `busy`, while something works in the checkout: `THREAD_BUSY` for the
 * thread's own turn, checks, Land or sub-agents, `LEASE_BUSY` for another holder (as Keep answers).
 */
export interface Blocked {
  busy: "THREAD_BUSY" | "LEASE_BUSY" | null;
  text: string;
}

/**
 * Why Land can't start now, or null. The lease answers for sub-agents: the thread's turn group
 * holds the checkout until its last sub-agent's turn ends (lifecycle.md I-L6).
 */
export async function landBlocked(
  core: EngineCore,
  x: Landable,
  facts: Pick<LandFacts, "head" | "dirty">,
): Promise<Blocked | null> {
  const v = x.view;
  const t = v.thread;
  const busy = (text: string): Blocked => ({ busy: "THREAD_BUSY", text });
  if (t.land && ACTIVE_LAND.has(t.land.state)) return busy(landWords.running);
  if (v.activeTurn) return busy(BUSY_TEXT.turn);
  if ((v.review?.live.length ?? 0) > 0) return busy(BUSY_TEXT.checks);
  // The lease answers for the rest: the thread's turn group holds it until its last sub-agent ends.
  const lease = leaseState(await loadLeaseRow(core.store, x.checkout.identity));
  if (heldByOwnGroup(lease, t.id)) return busy(BUSY_TEXT.subagent);
  if (lease.state !== "free") return { busy: "LEASE_BUSY", text: BUSY_TEXT.busy };
  if (!facts.head || (facts.head !== t.keptCommit && facts.head !== t.land?.commit)) {
    return { busy: null, text: landWords.moved };
  }
  if (facts.dirty.length > 0)
    return { busy: null, text: landWords.dirty(x.checkout.path, facts.dirty) };
  return null;
}

/** The attempt a Land left behind (`land.refresh`): no Keep or readiness checks. */
export function attemptOf(v: ThreadView, branch: string): Landable | null {
  const c = v.checkout;
  if (c?.kind !== "worktree") return null;
  return { view: v, checkout: c, branch: c.branch ?? branch, repo: v.project.path };
}

/** The approved checks Land runs first (none in an untrusted project), by name. */
export async function landCheckNames(core: EngineCore, v: ThreadView): Promise<string[]> {
  if (!v.project.trusted) return [];
  const checks = await approvedChecks(core.store, v.project.id, v.thread.taskId);
  return checks.map((d) => d.name);
}

/** What a preview was built from; `land.start` refuses (STALE_SOURCE) once any of it changed. */
export function landRevision(x: Landable, f: LandFacts): string {
  const t = x.view.thread;
  const what = {
    v: 1,
    head: f.head,
    kept: t.keptCommit ?? null,
    target: f.target,
    tip: f.targetTip,
    land: t.land ? [t.land.id, t.land.state] : null,
    mine: f.mine?.inTheWay.map((c) => [c.kind, c.path]) ?? [],
  };
  return `lp1_${sha256Hex(canonicalJson(what)).slice(0, 32)}`;
}

/** `land.preview`: both choices, and why either can't run now. A read. */
export async function previewLand(
  core: EngineCore,
  p: { threadId: ThreadId },
): Promise<LandPreview> {
  const loaded = await loadView(core.store, p.threadId);
  if (!loaded) throw notFound("thread", p.threadId);
  const x = landable(loaded.view);
  const facts = await landFacts(core, x);
  const [pr, checks, blocked, planTick] = await Promise.all([
    prFacts(core, x.repo, facts.target),
    landCheckNames(core, x.view),
    landBlocked(core, x, facts),
    plannedTick(core, x, facts),
  ]);
  const own = facts.mine;
  return {
    previewId: landRevision(x, facts),
    threadId: p.threadId,
    branch: x.branch,
    source: facts.head ?? (x.view.thread.keptCommit as string),
    target: facts.target,
    behind: facts.plan?.behind ?? 0,
    ahead: facts.plan?.ahead ?? 0,
    patchStat: facts.stats,
    conflicts: facts.plan?.conflicts ?? [],
    checks,
    merge: mergeChoice(facts),
    pr: {
      available: pr.tools !== null,
      reason: pr.reason,
      ...(pr.signIn ? { signIn: true } : {}),
      ...(pr.tools ? { via: pr.tools.via } : {}),
      repo: pr.repo ? `${pr.repo.owner}/${pr.repo.name}` : null,
      remote: pr.remote,
      base: pr.base,
    },
    blocked: blocked?.text ?? null,
    dirty: facts.dirty.slice(0, 20),
    ...(planTick ? { planTick } : {}),
    ...(own && own.inTheWay.length + own.others.length > 0
      ? {
          mine: {
            files: own.inTheWay,
            commit: commitChoice(own),
            others: { count: own.others.length, paths: own.others.slice(0, 20) },
          },
        }
      : {}),
  };
}

/** What `tickPlan` would do, read from the tree the target will have; null without a plan item. */
async function plannedTick(core: EngineCore, x: Landable, f: LandFacts) {
  const { id: threadId, taskId } = x.view.thread;
  const task = await loadTask(core.store, taskId);
  if (!task?.planItem || task.planItem.settled || !f.target || !f.plan?.tree) return null;
  const during = { planned: f.plan.tree };
  const landing = { threadId, branch: f.target, commit: null, during };
  return (await tickFacts(core, { ...task, planItem: task.planItem }, landing)).preview;
}
