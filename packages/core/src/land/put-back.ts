// `land.putBack` (protocol.md §6 "Land"): the user asks for changes a Land set aside and couldn't put back.
// They go back as they were when they fit now; files changed on both sides get both versions, marked, and
// then the stash stays too. A file with newer changes refuses it with nothing written. Asking again after a
// crash does what is left.
import { putBack } from "@mythra/git";
import type { Checkout, LandSetAside, ThreadId } from "@mythra/protocol";
import { checkRev, invalidState } from "../engine/errors.ts";
import { acquireGitOp, fromGitError } from "../engine/git-ops.ts";
import type { Handled, HandlerCtx } from "../engine/handlers/context.ts";
import type { ThreadStep } from "../engine/view.ts";
import { checkoutAt, whileStill } from "./branch.ts";
import { ACTIVE_LAND } from "./facts.ts";
import { whyNot } from "./mine.ts";
import { landNotice, patchLand, releaseLand } from "./record.ts";
import { landWords } from "./words.ts";

export async function putMineBack(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; stash: string },
): Promise<Handled> {
  const { core } = ctx;
  const { git } = core.ports.land;
  const actor = core.actor(a.threadId);
  const find = (s: ThreadStep): LandSetAside => {
    const land = s.thread.land;
    if (land && ACTIVE_LAND.has(land.state)) throw invalidState("landing", landWords.running);
    const e = land?.setAside?.find((x) => x.stash === a.stash && x.state === "kept");
    if (!e) throw invalidState("nothingSetAside", landWords.mineNothing);
    return e;
  };
  const first = await actor.step((s) => {
    checkRev(s.thread.rev, ctx.expectRev);
    return find(s);
  });
  const { folder } = first.value;
  const identity = await core.ports.git.realPath(folder);
  const held = (
    await actor.step(async (s): Promise<Checkout | null> => {
      find(s);
      const c = await checkoutAt(core.store, identity);
      if (c) await acquireGitOp(s, core.store, c, "land", ctx.cmd.id);
      return c;
    })
  ).value;
  const free = async (s: ThreadStep) => {
    if (held) await releaseLand(core, s, held, ctx.cmd.id);
  };

  let marked: string[] = [];
  let gone = false;
  try {
    const r = await whileStill(git, folder, () => putBack(git, folder, a.stash, { marks: true }));
    if (r.as === "changed" || r.as === "conflict") throw invalidState("changed", whyNot(r));
    if (r.as === "marked") marked = r.files;
    gone = r.as === "gone";
  } catch (err) {
    await actor.step(free);
    throw fromGitError(err, a.threadId);
  }
  const r = await actor.step(async (s) => {
    await free(s);
    const land = s.thread.land;
    const e = land?.setAside?.find((x) => x.stash === a.stash);
    if (land && e) {
      const left = land.setAside?.flatMap((x) => {
        if (x !== e) return [x];
        const { why: _, ...rest } = e;
        const why = landWords.mineMarked(marked, e.name);
        return marked.length > 0 ? [{ ...rest, state: "marked" as const, why }] : [];
      });
      patchLand(s, land.id, { setAside: left?.length ? left : undefined });
      const said = gone
        ? landWords.mineGone
        : marked.length > 0
          ? landWords.mineMarked(marked, e.name)
          : landWords.mineBack(e.files);
      landNotice(s, said);
    }
    s.tx.result = { marked };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}
