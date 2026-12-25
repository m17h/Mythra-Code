// `land.start` (protocol.md §6 "Land"): claims a kept attempt for Land, once, then answers; the
// job (run.ts) goes on in the background and `Thread.land` says how it went.
//
// The claim is one step of the thread's actor: the revision, the attempt and why it might be busy
// are checked again, the checkout's Git-op lease is taken (compare-and-set: a second click, another
// window or a turn starting meanwhile is refused), and the Land is recorded `checking`, with the
// command's receipt. The same cmd.id never runs twice (its receipt, or the in-flight join), and a
// different one finds the Land running and the lease held. The preview must still describe the
// attempt and the target (else STALE_SOURCE).
import type { LandMine, LandMode, LandRecord, ThreadId } from "@mythra/protocol";
import { checkRev, EngineError, invalidState, notFound } from "../engine/errors.ts";
import { acquireGitOp } from "../engine/git-ops.ts";
import type { Handled, HandlerCtx } from "../engine/handlers/context.ts";
import { loadView } from "../engine/view.ts";
import {
  commitChoice,
  landable,
  landBlocked,
  landFacts,
  landRevision,
  mergeChoice,
  prFacts,
} from "./facts.ts";
import { launchLand } from "./run.ts";
import { landWords } from "./words.ts";

interface StartArgs {
  threadId: ThreadId;
  mode: LandMode;
  target: string;
  previewId: string;
  tickPlan?: boolean;
  mine?: LandMine;
}

export async function startLand(ctx: HandlerCtx, a: StartArgs): Promise<Handled> {
  const { core } = ctx;
  const loaded = await loadView(core.store, a.threadId);
  if (!loaded) throw notFound("thread", a.threadId);
  checkRev(loaded.view.thread.rev, ctx.expectRev);
  const x = landable(loaded.view);
  const facts = await landFacts(core, x);
  if (facts.target !== a.target || landRevision(x, facts) !== a.previewId) {
    throw new EngineError(
      "STALE_SOURCE",
      "The attempt or your branch changed since this was shown; look again.",
    );
  }
  if (a.mode === "merge" && !facts.targetTip) {
    throw invalidState("targetGone", landWords.targetGone(a.target));
  }
  if (a.mode === "merge" && facts.plan?.kind === "upToDate") {
    throw invalidState("upToDate", landWords.upToDate(a.target));
  }
  // The user's own changes in the way are asked about before anything runs, never after the checks.
  const own = a.mode === "merge" ? facts.mine : null;
  const inTheWay = own?.inTheWay.map((c) => c.path) ?? [];
  if (own && a.mode === "merge") {
    const merge = mergeChoice(facts);
    if (merge.reason) throw invalidState("mergeUnavailable", merge.reason);
    if (inTheWay.length > 0 && !a.mine) {
      throw invalidState("changesInTheWay", landWords.mineInTheWay(inTheWay));
    }
    const commit = commitChoice(own);
    if (a.mine?.as === "commit" && commit.reason) {
      throw invalidState("commitUnavailable", commit.reason);
    }
  }
  if (a.mode === "pr") {
    const pr = await prFacts(core, x.repo, facts.target);
    if (!pr.tools) throw invalidState("prUnavailable", pr.reason ?? landWords.noRemote);
  }
  // One Land per command: its id is the command's, so a retry names the same Land.
  const landId = `lnd_${ctx.cmd.id.replace(/[^0-9A-Za-z]/g, "")}`;
  const r = await core.actor(a.threadId).step(async (s) => {
    checkRev(s.thread.rev, ctx.expectRev);
    const y = landable(s.view);
    const open = s.thread.land;
    if (open?.state === "prOpen" && a.mode === "pr" && open.source === facts.head && open.pr?.url) {
      throw invalidState("prOpen", landWords.prAlreadyOpen(open.pr.url));
    }
    const blocked = await landBlocked(core, y, facts);
    if (blocked) {
      throw blocked.busy
        ? new EngineError(blocked.busy, blocked.text)
        : invalidState("notLandable", blocked.text);
    }
    await acquireGitOp(s, core.store, y.checkout, "land", landId);
    // What an earlier Land couldn't put back stays on the record, so it's still offered.
    const setAside = open?.setAside ?? [];
    const pr = stillOpen(open);
    s.view.thread = {
      ...s.thread,
      // An earlier Land's merge, when the engine stopped before it said so (`LandJob.landing`).
      keptCommit: facts.head as string,
      land: {
        id: landId,
        mode: a.mode,
        target: a.target,
        state: "checking",
        step: null,
        source: facts.head as string,
        ...(pr ? { pr } : {}),
        ...(a.mode === "pr" && open?.prWords ? { prWords: open.prWords } : {}),
        ...(a.mode === "merge" && a.tickPlan ? { tickPlan: true as const } : {}),
        ...(a.mine && inTheWay.length > 0 ? { mine: a.mine } : {}),
        ...(setAside.length > 0 ? { setAside } : {}),
        startedAt: s.at,
        updatedAt: s.at,
      },
    };
    s.tx.result = { landId };
    s.tx.afterCommit(() => launchLand(core, a.threadId, landId));
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

/** The pull request an earlier Land left open: the new one shows it until it finds or opens its own. */
function stillOpen(land: LandRecord | undefined): LandRecord["pr"] {
  if (land?.pr?.state !== "open") return undefined;
  const { merge: _, ...pr } = land.pr;
  return pr;
}
