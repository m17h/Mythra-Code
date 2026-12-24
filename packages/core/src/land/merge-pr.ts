// "Merge pull request" (protocol.md §6 "Land"): whether the attempt's open pull request can be merged on
// GitHub, and merging it there, once the user confirmed. Once it's merged, `merged` (refresh.ts) takes
// over as if it had been merged on GitHub's page: the local branch follows, then cleanup.
import {
  GhError,
  type MergeMethod,
  type MergeRules,
  type PullRequestDetail,
  type PullRequests,
} from "@mythra/git";
import type { LandRecord, PullRequestInfo, ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, invalidState, notFound } from "../engine/errors.ts";
import type { Handled, HandlerCtx } from "../engine/handlers/context.ts";
import { loadView } from "../engine/view.ts";
import { pullTools } from "./pulls.ts";
import { landNotice, patchLand } from "./record.ts";
import { merged, repoOf } from "./refresh.ts";
import { landWords } from "./words.ts";

/** The threads whose pull request is being merged right now, per engine. */
const merging = new WeakMap<EngineCore, Set<ThreadId>>();

type Open = LandRecord & { pr: { number: number } };

function openPr(land: LandRecord | undefined): Open {
  if (land?.state !== "prOpen" || land.pr?.number === undefined) {
    throw invalidState(land?.state ?? "noLand", "This attempt has no open pull request.");
  }
  return land as Open;
}

async function pullsOf(core: EngineCore, cwd: string, land: LandRecord) {
  const repo = await repoOf(core, cwd, land);
  const tools = await pullTools(core, cwd, repo);
  if (!tools.pulls) throw invalidState(tools.signIn ? "signIn" : "unavailable", tools.reason);
  return { repo, pulls: tools.pulls };
}

/** Why GitHub wouldn't merge it now, in words, or null. */
function whyBlocked(pr: PullRequestDetail, rules: MergeRules, base: string): string | null {
  if (pr.state !== "OPEN") return "It isn't open any more.";
  if (!rules.allowed) return "Your GitHub account can't merge pull requests in this repository.";
  if (pr.draft || pr.mergeState === "draft") {
    return "It's still a draft. Mark it ready for review on GitHub first.";
  }
  if (pr.mergeable === false || pr.mergeState === "dirty") {
    return `It conflicts with ${base}. Ask the agent to merge ${base} into its branch, then Keep and Land again.`;
  }
  if (pr.mergeState === "blocked") {
    return "The repository's rules don't allow it yet: it still needs a review or a check on GitHub.";
  }
  if (pr.mergeState === "behind") {
    return `The repository wants ${base}'s latest commits in its branch first. Update it on GitHub.`;
  }
  if (pr.mergeable === null) {
    return "GitHub is still working out whether it can be merged. Look again in a moment.";
  }
  return rules.methods.length === 0 ? "The repository allows no way of merging." : null;
}

/** `land.pullRequest`. */
export async function pullRequestInfo(
  core: EngineCore,
  p: { threadId: ThreadId },
): Promise<PullRequestInfo> {
  const loaded = await loadView(core.store, p.threadId);
  if (!loaded) throw notFound("thread", p.threadId);
  const land = openPr(loaded.view.thread.land);
  const { repo, pulls } = await pullsOf(core, loaded.view.project.path, land);
  const { number, base } = land.pr;
  const [pr, rules] = await Promise.all([pulls.view({ repo, number }), pulls.rules(repo)]);
  const { preferred, methods } = rules;
  return {
    state: pr.state === "OPEN" ? "open" : pr.state === "MERGED" ? "merged" : "closed",
    number,
    title: pr.title,
    repo: land.pr.repo,
    base,
    head: pr.head,
    methods: preferred ? [preferred, ...methods.filter((m) => m !== preferred)] : methods,
    blocked: whyBlocked(pr, rules, base),
    warning: pr.mergeState === "unstable" ? "A check on GitHub failed or is still running." : null,
  };
}

/** `land.mergePullRequest`. */
export async function mergePullRequest(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; method: MergeMethod; head: string },
): Promise<Handled> {
  const { core } = ctx;
  const { threadId } = a;
  const now = merging.get(core) ?? new Set<ThreadId>();
  merging.set(core, now);
  if (now.has(threadId)) throw new EngineError("THREAD_BUSY", landWords.merging);
  now.add(threadId);
  try {
    return await merge(ctx, a);
  } finally {
    now.delete(threadId);
  }
}

async function merge(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; method: MergeMethod; head: string },
): Promise<Handled> {
  const { core } = ctx;
  const actor = core.actor(a.threadId);
  const seen = (
    await actor.step((s) => {
      checkRev(s.thread.rev, ctx.expectRev);
      return { land: openPr(s.thread.land), cwd: s.view.project.path };
    })
  ).value;
  const { land, cwd } = seen;
  const { repo, pulls } = await pullsOf(core, cwd, land);
  const { number } = land.pr;

  /** Sets or clears `pr.merge`, unless the Land moved on meanwhile. */
  const mark = (state: "intent" | "unknown" | null, notice?: string, cmd?: HandlerCtx["cmd"]) =>
    actor.step((s) => {
      const cur = s.thread.land;
      if (cur?.id === land.id && cur.state === "prOpen" && cur.pr) {
        const { merge: _, ...pr } = cur.pr;
        patchLand(s, land.id, {
          pr: { ...pr, ...(state ? { merge: { method: a.method, state } } : {}) },
        });
        if (notice) landNotice(s, notice);
      }
      if (cmd) s.tx.result = { state: s.thread.land?.state ?? land.state, unknown: true };
    }, cmd);

  // Committed before GitHub is asked, so an engine that dies here leaves a trace of it.
  await mark("intent");
  let refused: string | null;
  try {
    refused = await pulls.merge({ repo, number, method: a.method, head: a.head });
  } catch (err) {
    if (err instanceof GhError && err.code === "timeout") {
      const r = await mark("unknown", landWords.mergeUnknown(number), ctx.cmd);
      return { tx: r.tx, commit: r.commit };
    }
    await mark(null);
    const signIn = err instanceof GhError && err.code === "signIn";
    throw invalidState(signIn ? "signIn" : "notMerged", (err as Error).message);
  }
  // Refused, but perhaps because it's merged already: from GitHub's page, or by a request whose answer
  // was lost.
  const found = refused === null ? null : await look(pulls, { repo, number });
  if (refused !== null && found?.state !== "MERGED") {
    await mark(null);
    throw invalidState("notMerged", refused);
  }
  const url = found?.url ?? land.pr.url ?? "";
  await merged(core, a.threadId, land.id, { number, url, state: "MERGED" });
  const r = await actor.step((s) => {
    s.tx.result = { state: s.thread.land?.state ?? land.state, unknown: false };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

const look = (pulls: PullRequests, o: Parameters<PullRequests["view"]>[0]) =>
  pulls.view(o).catch(() => null);
