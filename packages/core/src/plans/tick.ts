// Ticking an item after its work landed (`plan.tick`, `plan.leaveOpen`, and Land's own tick;
// protocol.md §6 "Plans"). This is the only place Mythra writes a plan. One commit on the branch the
// work landed on changes the boxes the preview showed and nothing else; the branch moves by
// compare-and-set, and the folder it's checked out in follows under a Git-op lease (`tick`).
//
// 1. The preview is worked out again. Unless it's the one the user saw, nothing happens
//    (STALE_SOURCE); a `decision` also needs `accept`, and a `choose` the item they picked.
// 2. A step of the landed attempt's thread takes the folder's lease.
// 3. The commit and the branch move.
// 4. A step settles the task with the command's receipt and frees the lease.
// A crash between 3 and 4 leaves the item ticked in Git: the next preview says `ticked`, and ticking
// then only records it. One in the middle of 3, with the folder at the commit and the branch not, is
// undone at the next start (`recoverTicks`), and the item is as it was before.
import { commitFile, isGitError, undoCutMove } from "@mythra/git";
import { tickItems } from "@mythra/plans";
import type { Checkout, TaskId, TaskPlanItem } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { EngineError, invalidState } from "../engine/errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "../engine/git-ops.ts";
import { type Handled, type HandlerCtx, onThread } from "../engine/handlers/context.ts";
import type { ThreadStep } from "../engine/view.ts";
import { advanceBranch, checkoutAt, folderOfBranch } from "../land/branch.ts";
import {
  type Landing,
  landingOf,
  type PlanTask,
  planTask,
  type TickWrite,
  tickFacts,
} from "./tick-facts.ts";
import { nameOf, planWords } from "./words.ts";

interface TickArgs {
  taskId: TaskId;
  previewId: string;
  item?: string;
  accept?: boolean;
}

export async function tickPlan(ctx: HandlerCtx, a: TickArgs): Promise<Handled> {
  const { core } = ctx;
  const task = await planTask(core.store, a.taskId);
  const landing = await landingOf(core.store, task.id);
  const { preview, write } = await tickFacts(core, task, landing, a.item);
  if (!landing) throw invalidState("notLanded", planWords.notLanded);
  if (preview.previewId !== a.previewId) throw new EngineError("STALE_SOURCE", planWords.stale);
  if (preview.state === "blocked" || preview.state === "choose") {
    throw invalidState(preview.state, preview.reasons.join(" "));
  }
  if (preview.state === "decision" && a.accept !== true) {
    throw invalidState("decision", `${preview.reasons.join(" ")} ${planWords.decide}`);
  }
  const actor = core.actor(landing.threadId);
  const held = await claim(ctx, task, landing, write);
  let commit: string | null = null;
  try {
    if (write) commit = await writeTick(core, write);
  } catch (err) {
    if (held) await actor.step((s) => release(core, s, held, ctx.cmd.id));
    if (isGitError(err, "dirty")) throw invalidState("dirty", planWords.dirty(write?.path ?? ""));
    if (isGitError(err, "head-moved")) throw new EngineError("STALE_SOURCE", planWords.stale);
    throw fromGitError(err, landing.threadId);
  }
  return onThread(ctx, landing.threadId, async (s) => {
    if (held) await release(core, s, held, ctx.cmd.id);
    await settle(core, s, task, commit);
    s.tx.result = { commit };
  });
}

/** Step 2: the item is still unsettled, and the folder's lease, when a thread uses that folder. */
async function claim(
  ctx: HandlerCtx,
  task: PlanTask,
  landing: Landing,
  write: TickWrite | null,
): Promise<Checkout | null> {
  const { core } = ctx;
  const identity = write?.folder ? await core.ports.git.realPath(write.folder) : null;
  const r = await core.actor(landing.threadId).step(async (s) => {
    await unsettled(core, task.id);
    const folder = identity ? await checkoutAt(core.store, identity) : null;
    if (folder) await acquireGitOp(s, core.store, folder, "tick", ctx.cmd.id);
    return folder;
  });
  return r.value;
}

function release(core: EngineCore, s: ThreadStep, c: Checkout, opId: string): Promise<void> {
  return releaseGitOp(s, core.store, c, opId, (id) => core.wakeLeaseWaiters(id));
}

async function unsettled(core: EngineCore, taskId: TaskId): Promise<PlanTask> {
  const task = await planTask(core.store, taskId);
  if (task.planItem.settled) throw invalidState("settled", planWords.settled);
  return task;
}

/** The commit that ticks `w.items`, with the branch and its folder moved to it. */
async function writeTick(core: EngineCore, w: TickWrite): Promise<string> {
  const git = core.ports.land.git;
  const commit = await commitFile(git, w.repo, {
    parent: w.tip,
    path: w.path,
    mode: w.file.mode,
    bytes: Buffer.from(tickItems(w.text, w.items), "utf8"),
    message: planWords.commit(nameOf(w.item), w.path),
  });
  const { branch, folder, tip: from } = w;
  const message = "mythra: tick a plan item";
  await advanceBranch(git, w.repo, { branch, folder, from, to: commit, message });
  return commit;
}

/**
 * Engine start, after the Lands (a tick that Land was making went back with them): puts back the
 * folder of a tick that was cut short. Only an item that has landed and isn't settled can have one.
 */
export async function recoverTicks(core: EngineCore): Promise<void> {
  const { git } = core.ports.land;
  const branches = await core.store.all<{ repo: string; branch: string }>(
    `SELECT DISTINCT json_extract(p.doc, '$.path') AS repo,
            json_extract(h.doc, '$.land.target') AS branch
       FROM tasks k JOIN threads h ON h.task_id = k.id JOIN projects p ON p.id = k.project_id
      WHERE json_extract(k.doc, '$.planItem') IS NOT NULL
        AND json_extract(k.doc, '$.planItem.settled') IS NULL
        AND json_extract(h.doc, '$.land.state') = 'landed'
        AND json_extract(p.doc, '$.state') = 'ready'`,
  );
  for (const { repo, branch } of branches) {
    try {
      const folder = await folderOfBranch(git, repo, branch);
      if (folder) await undoCutMove(git, folder);
    } catch (err) {
      core.log(`looking for a tick cut short on ${branch} in ${repo} failed`, err);
    }
  }
}

/** Records the item as ticked, by `commit` or by someone else, with a line in the thread. */
async function settle(core: EngineCore, s: ThreadStep, was: PlanTask, commit: string | null) {
  const task = await planTask(core.store, was.id);
  const { path, item } = task.planItem;
  const name = nameOf({ id: item.id ?? null, text: item.text });
  record(s, task, { as: "ticked", ...(commit === null ? {} : { commit }), at: s.at });
  notice(s, commit ? planWords.tickedAs(name, path, commit) : planWords.tickedAlready(name, path));
}

function record(s: ThreadStep, task: PlanTask, settled: NonNullable<TaskPlanItem["settled"]>) {
  s.track("task", task);
  s.put("task", { ...task, planItem: { ...task.planItem, settled } });
}

function notice(s: ThreadStep, text: string): void {
  s.addItem({ type: "notice", turnId: null, notice: "info", text });
}

/** `plan.leaveOpen`: the item stays as it is, and the board offers it again. Writes no file. */
export async function leaveOpen(ctx: HandlerCtx, a: { taskId: TaskId }): Promise<Handled> {
  const { core } = ctx;
  await planTask(core.store, a.taskId);
  const landing = await landingOf(core.store, a.taskId);
  if (!landing) throw invalidState("notLanded", planWords.notLanded);
  return onThread(ctx, landing.threadId, async (s) => {
    const task = await unsettled(core, a.taskId);
    const { path, item } = task.planItem;
    record(s, task, { as: "left", at: s.at });
    notice(s, planWords.left(nameOf({ id: item.id ?? null, text: item.text }), path));
  });
}

/**
 * Land's own tick (`land.start` `tickPlan`), once the branch has the work. It ticks only what needs no
 * decision; anything else is left to the user, with the reason in the thread. `hold` makes the
 * folder it writes in Land's, if it isn't yet, and is false while something else runs there. It's
 * null for a Land the engine died in: then this only says what became of the tick. The work has
 * landed whatever happens here, so this never throws.
 */
export async function tickAfterLand(
  core: EngineCore,
  o: { taskId: TaskId } & Omit<Landing, "during" | "pr">,
  hold: ((folder: string) => Promise<boolean>) | null,
): Promise<void> {
  try {
    const task = await planTask(core.store, o.taskId);
    if (task.planItem.settled) return;
    const { preview, write } = await tickFacts(core, task, { ...o, during: "landed" });
    const { path, item } = task.planItem;
    const name = nameOf({ id: item.id ?? null, text: item.text });
    const ready = preview.state === "ready";
    const tick = hold && ready ? write : null;
    const free = hold && tick?.folder ? await hold(tick.folder) : true;
    const settled = free && (tick !== null || preview.state === "ticked");
    const commit = settled && tick ? await writeTick(core, tick) : null;
    const reasons = ready ? planWords.engineStopped : preview.reasons.join(" ");
    const why = free ? reasons : planWords.folderBusy(o.branch);
    await core.actor(o.threadId).step(async (s) => {
      if (settled) await settle(core, s, task, commit);
      else notice(s, planWords.notTicked(name, path, why));
    });
  } catch (err) {
    core.log(`ticking the plan item of ${o.taskId}`, err);
  }
}
