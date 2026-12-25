// `land.refresh` (protocol.md §6 "Land"): looks again at a Land's pull request when the user comes
// back to the thread or asks; never on a timer. It reads first (GitHub, `ls-remote`). Only a merged pull
// request writes: the local branch fast-forwards to the remote base (never a reset; skipped, with
// the reason, when it can't), then cleanup and the retention inventory. It never pushes or opens a
// pull request: a push or pull request that ended `unknown` is only ever looked up.
import {
  fetchBranch,
  type GitHubRepo,
  gitHubRepo,
  isAncestor,
  type PullRequest,
  remoteBranchTip,
  remoteUrl,
  resolveCommit,
} from "@mythra/git";
import type { LandRecord, ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, invalidState } from "../engine/errors.ts";
import { acquireGitOp } from "../engine/git-ops.ts";
import type { Handled, HandlerCtx } from "../engine/handlers/context.ts";
import type { ThreadView } from "../engine/view.ts";
import { gitHubRepoAt } from "../remotes/status.ts";
import { ACTIVE_LAND, attemptOf } from "./facts.ts";
import { pullTools } from "./pulls.ts";
import { type LandPatch, LandStop, landNotice, patchLand } from "./record.ts";
import { LandJob } from "./run.ts";
import { landWords } from "./words.ts";

type Look = { patch: LandPatch; notice: string | null } | { merged: PullRequest } | null;

export async function refreshLand(ctx: HandlerCtx, a: { threadId: ThreadId }): Promise<Handled> {
  const { core } = ctx;
  const actor = core.actor(a.threadId);
  const seen = (
    await actor.step((s) => {
      checkRev(s.thread.rev, ctx.expectRev);
      const land = s.thread.land;
      if (!land) throw invalidState("noLand", "This attempt hasn't been landed.");
      return { land, view: s.view };
    })
  ).value;
  const found = await look(core, seen.view, seen.land);
  if (found && "merged" in found) await merged(core, a.threadId, seen.land.id, found.merged);
  const r = await actor.step((s) => {
    if (found && "patch" in found && patchLand(s, seen.land.id, found.patch) && found.notice) {
      landNotice(s, found.notice);
    }
    s.tx.result = { state: s.thread.land?.state ?? seen.land.state };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

/** The pull request's repository: from its URL, else from the pushed-to remote's URL. */
export async function repoOf(core: EngineCore, cwd: string, land: LandRecord): Promise<GitHubRepo> {
  const m = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(land.pr?.url ?? "");
  const [, host = "", owner = "", name = ""] = m ?? [];
  const named = m && gitHubRepo(host.toLowerCase(), owner, name);
  if (named) return named;
  const { git } = core.ports.land;
  const repo = land.push && gitHubRepoAt(git, await remoteUrl(git, cwd, land.push.remote));
  if (!repo) throw new LandStop("Couldn't tell which GitHub repository the pull request is in.");
  return repo;
}

/** What the remote and GitHub say now; reads only. */
async function look(core: EngineCore, v: ThreadView, land: LandRecord): Promise<Look> {
  if (land.mode !== "pr" || ACTIVE_LAND.has(land.state) || land.state === "landed") return null;
  const { git } = core.ports.land;
  const cwd = v.project.path;
  const head = land.push?.branch ?? v.checkout?.branch ?? "";
  const push = land.push;
  if (push && push.state !== "pushed") {
    const tip = await remoteBranchTip(git, cwd, { remote: push.remote, branch: push.branch });
    if (tip !== land.commit) {
      const error = "The push didn't land, so nothing was pushed. Land again.";
      return { patch: { push: undefined, error }, notice: null };
    }
    if (!land.pr) {
      const error = "The push did land, but no pull request was opened. Land again to open one.";
      return { patch: { push: { ...push, state: "pushed" }, error }, notice: null };
    }
  }
  const pr = land.pr;
  if (!pr) return null;
  if (pr.state === "merged" && pr.number !== undefined) {
    // Merged, but the engine stopped before the branch update and cleanup: finish them.
    return { merged: { number: pr.number, url: pr.url ?? "", state: "MERGED" } };
  }
  const repo = await repoOf(core, cwd, land);
  const { pulls, ...none } = await pullTools(core, cwd, repo);
  if (!pulls) throw invalidState("unavailable", "reason" in none ? none.reason : "");
  let now: PullRequest | null;
  if (pr.state === "intent" || pr.state === "unknown") {
    now = await pulls.find({ repo, head, base: pr.base });
    if (!now) {
      const error = "No pull request was opened. Land again to open one.";
      return { patch: { pr: undefined, error }, notice: null };
    }
  } else if (pr.state === "open" && pr.number !== undefined) {
    now = await pulls.view({ repo, number: pr.number });
  } else {
    return null;
  }
  const { merge, ...rest } = pr;
  const seen = { ...rest, url: now.url, number: now.number };
  // An earlier Land's, which this one stopped before it got to: once it's over, this commit isn't in it.
  if (pr.state === "open" && land.state !== "prOpen") {
    if (now.state !== "OPEN") {
      const over = now.state === "MERGED" ? landWords.prMergedEarlier : landWords.prClosed;
      return { patch: { pr: undefined }, notice: over(now.number) };
    }
    if (!push) return null;
    // This one's commits were pushed to it, so it's this one's now.
    const patch = { state: "prOpen" as const, error: undefined, pr: seen };
    return {
      patch: { ...patch, push: { ...push, state: "pushed" } },
      notice: landWords.prOpened(now.number, pr.base, true),
    };
  }
  if (now.state === "MERGED") return { merged: now };
  if (now.state === "CLOSED") {
    const patch = { state: "prClosed" as const, pr: { ...seen, state: "closed" as const } };
    return { patch, notice: landWords.prClosed(now.number) };
  }
  // Asked to merge it, and it isn't: the user can ask again.
  if (pr.state === "open") return merge ? { patch: { pr: rest }, notice: null } : null;
  const patch = {
    state: "prOpen" as const,
    error: undefined,
    pr: { ...seen, state: "open" as const },
  };
  return { patch, notice: landWords.prOpened(now.number, pr.base, true) };
}

/**
 * The pull request merged: claim the Land again (once: a second refresh finds it `landing`), take
 * the attempt's lease when nothing else holds it, update the local branch, clean up, settle.
 */
export async function merged(
  core: EngineCore,
  threadId: ThreadId,
  landId: string,
  pr: PullRequest,
): Promise<void> {
  const claim = (
    await core.actor(threadId).step(async (s) => {
      const land = s.thread.land;
      if (land?.id !== landId || ACTIVE_LAND.has(land.state) || !land.pr) return null;
      const x = attemptOf(s.view, land.push?.branch ?? "");
      if (!x) return null;
      const { merge: _, ...was } = land.pr;
      const record = { ...was, state: "merged" as const, url: pr.url, number: pr.number };
      const next = patchLand(s, landId, { state: "landing", step: "baseUpdate", pr: record });
      // Cleanup needs the checkout's lease: refused while the agent or its sub-agents work there.
      let busy: string | null = x.checkout.removedAt ? "It was already removed." : null;
      if (!busy) {
        busy = await acquireGitOp(s, core.store, x.checkout, "land", landId).then(
          () => null,
          (err) =>
            err instanceof EngineError && err.code === "THREAD_BUSY"
              ? "The agent or one of its sub-agents is working in it."
              : "Another task is using it.",
        );
      }
      return next ? { x, land: next, held: busy === null, busy } : null;
    })
  ).value;
  if (!claim) return;
  const job = new LandJob(core, claim.x, claim.land);
  const remote = claim.land.push?.remote ?? "origin";
  const base = claim.land.pr?.base ?? claim.land.target;
  try {
    const up = await updateBase(job, remote, base);
    const { target } = claim.land;
    const into = up.into
      ? { ref: up.into, name: `${remote}/${base}` }
      : { ref: `refs/heads/${target}`, name: target };
    const prKeep = { remote, branch: claim.x.branch, number: pr.number, url: pr.url };
    let inventory: LandRecord["inventory"];
    let cleaned = false;
    if (claim.held) {
      const done = await job.cleanup({ into, pr: prKeep });
      ({ inventory, cleaned } = done);
    } else {
      const why = claim.busy ?? "Another task is using it.";
      inventory = {
        removed: [],
        kept: [
          {
            kind: "worktree",
            label: "Worktree folder",
            detail: `${claim.x.checkout.path}. ${why}`,
          },
        ],
      };
    }
    const patch = {
      state: "landed" as const,
      baseUpdate: up.baseUpdate,
      inventory,
      error: undefined,
    };
    await job.stop(patch, landWords.prMerged(pr.number, up.baseUpdate.detail, cleaned));
  } catch (err) {
    await job.fail(err);
  }
}

type BaseUpdate = NonNullable<LandRecord["baseUpdate"]>;

/**
 * The local branch catches up with the remote base after the merge: a fast-forward, or nothing
 * (never a reset). `into` is the remote base's commit, which cleanup checks the branch against.
 */
async function updateBase(
  job: LandJob,
  remote: string,
  base: string,
): Promise<{ baseUpdate: BaseUpdate; into: string | null }> {
  const { git } = job;
  const repo = job.x.repo;
  const target = job.land.target;
  const name = `${remote}/${base}`;
  const skipped = (detail: string) => ({ state: "skipped" as const, detail });
  const remoteTip = await fetchBranch(git, repo, { remote, branch: base });
  if (!remoteTip)
    return { baseUpdate: skipped(`${name} is gone, so ${target} wasn't changed.`), into: null };
  const local = await resolveCommit(git, repo, `refs/heads/${target}`).catch(() => null);
  if (!local) return { baseUpdate: skipped(`Your branch ${target} is gone.`), into: remoteTip };
  if (local === remoteTip) {
    return {
      baseUpdate: { state: "upToDate", detail: `${target} already matches ${name}.` },
      into: remoteTip,
    };
  }
  if (!(await isAncestor(git, repo, local, remoteTip))) {
    const detail = `${target} has commits that aren't on ${name}, so it wasn't changed.`;
    return { baseUpdate: skipped(detail), into: remoteTip };
  }
  try {
    await job.moveBranch(target, local, remoteTip);
  } catch (err) {
    if (err instanceof LandStop) return { baseUpdate: skipped(err.message), into: remoteTip };
    throw err;
  }
  const detail = `${target} fast-forwarded to ${name} (${remoteTip.slice(0, 7)}).`;
  return { baseUpdate: { state: "updated", detail }, into: remoteTip };
}
