// `plan.dispatch` (protocol.md §6 "Plans"): sends items of a plan to agents. Each becomes a task and
// a thread of its own in its own new worktree, all from the same commit and all in one transaction,
// so a retry or a crash never starts some of them twice. An item is named by its key and by what it
// said when the user picked it: if the plan says something else now, it isn't sent.

import { anchorOf, criteriaOf, type Plan, type PlanItem } from "@mythra/plans";
import type { BindingInput, PlanLink, PlanRefusal, Project, ProjectId } from "@mythra/protocol";
import { invalidState } from "../engine/errors.ts";
import { type Handled, type HandlerCtx, onGlobal } from "../engine/handlers/context.ts";
import { pickCheckout, writeRootThread } from "../engine/handlers/threads.ts";
import { loadProject } from "../engine/rows.ts";
import { currentBranch, type StartPoint, startPoint } from "../engine/start-point.ts";
import type { Tx } from "../engine/tx.ts";
import { setupWorktree } from "../engine/worktree.ts";
import { type PlanText, planFolder, readPlan } from "./files.ts";
import { planLinks } from "./links.ts";
import { itemMessage, itemTitle } from "./message.ts";
import { nameOf, planWords } from "./words.ts";

/** An item as the board showed it. */
interface Wanted {
  key: string;
  digest: string;
}

interface DispatchArgs {
  projectId: ProjectId;
  path: string;
  items: Wanted[];
  binding: BindingInput;
  note?: string;
}

/** What every item of one dispatch shares. */
interface Batch {
  project: Project;
  read: PlanText;
  /** The commit every worktree starts from, and what to say about it. */
  start: StartPoint;
  /** The branch it's on, where the work lands. */
  branch: string | null;
  binding: BindingInput;
  note: string | undefined;
}

export async function dispatchPlan(ctx: HandlerCtx, a: DispatchArgs): Promise<Handled> {
  const { core } = ctx;
  const { project, root } = await planFolder(core, a.projectId);
  if (project.kind !== "git") throw invalidState("notGit", planWords.notGit);
  const read = await readPlan(root, a.path);
  const { git } = core.ports;
  const head = await git.headCommit?.(project.path).catch(() => null);
  if (!head) throw invalidState("unborn", planWords.noCommit);
  const branch = await currentBranch(git, project.path);
  // Asked for once: every item starts from the same commit.
  const start = branch ? await startPoint(git, project.path, branch) : { commit: head, note: null };
  return onGlobal(ctx, async (tx, at) => {
    const now = await loadProject(core.store, project.id);
    if (now?.state !== "ready") throw invalidState(now?.state ?? "removed", planWords.noFolder);
    // Read in the lane: a dispatch right before this one has written its tasks by now.
    const links = await planLinks(core.store, project.id, read);
    const { picked, refused } = pick(read.plan, links, a.items);
    if (picked.length === 0) {
      throw invalidState("refused", planWords.nothingSent(refused.map((r) => r.reason)));
    }
    const batch: Batch = { project: now, read, start, branch, binding: a.binding, note: a.note };
    const started = [];
    for (const item of picked) started.push(await send(ctx, tx, at, batch, item));
    tx.result = { started, refused };
  });
}

async function send(ctx: HandlerCtx, tx: Tx, at: string, b: Batch, item: PlanItem) {
  const { core } = ctx;
  const { plan, path } = b.read;
  const picked = await pickCheckout(ctx, b.project, { kind: "newWorktree" }, at);
  // With its base from the start: made again after a crash, it still starts where the others did.
  const checkout = { ...picked.checkout, baseCommit: b.start.commit };
  const made = writeRootThread(core, tx, at, {
    project: b.project,
    checkout,
    isNew: picked.isNew,
    binding: b.binding,
    title: itemTitle(item),
    message: { text: itemMessage(b.read, item, b.note) },
    planItem: { path, revision: plan.revision, item: anchorOf(plan, item) },
    baseBranch: b.branch,
    ...(b.start.note ? { note: b.start.note } : {}),
  });
  tx.afterCommit(() => setupWorktree(core, made.threadId, checkout.id, b.start.commit));
  tx.afterCommit(() =>
    core.ports.criteria?.seed({
      principal: ctx.cmd.principal,
      taskId: made.taskId,
      statements: criteriaOf(plan, item),
    }),
  );
  return { key: item.key, ...made };
}

/** The items that can start now, in the plan's order, and why the others can't. */
function pick(plan: Plan, links: readonly PlanLink[], wanted: readonly Wanted[]) {
  const linked = new Map(links.map((l) => [l.item, l]));
  const picked = new Set<PlanItem>();
  const refused: PlanRefusal[] = [];
  const asked = plan.items.filter((i) => wanted.some((w) => w.key === i.key));
  for (const w of wanted) {
    if (!asked.some((i) => i.key === w.key)) refused.push({ key: w.key, reason: planWords.gone });
  }
  for (const item of asked) {
    const reason = refusal(plan, linked, picked, wanted, item);
    if (reason) refused.push({ key: item.key, reason: `${nameOf(item)}: ${reason}` });
    else picked.add(item);
  }
  return { picked: [...picked], refused };
}

function refusal(
  plan: Plan,
  linked: ReadonlyMap<string | null, PlanLink>,
  picked: ReadonlySet<PlanItem>,
  wanted: readonly Wanted[],
  item: PlanItem,
): string | null {
  if (wanted.some((w) => w.key === item.key && w.digest !== item.digest)) return planWords.changed;
  if (item.checked) return planWords.ticked;
  const active = (i: PlanItem) => linked.get(i.key)?.state === "active";
  const landed = (i: PlanItem) => linked.get(i.key)?.state === "landed";
  if (active(item)) return planWords.active;
  if (landed(item)) return planWords.landed;
  // An item is sent with everything nested in it, so two agents would do the same work.
  for (const around of ancestors(plan, item)) {
    if (picked.has(around)) return planWords.partOfSent(nameOf(around));
    if (active(around)) return planWords.partOf(nameOf(around));
    if (landed(around)) return planWords.partOfLanded(nameOf(around));
  }
  const part = plan.items.find((i) => active(i) && ancestors(plan, i).includes(item));
  return part ? planWords.hasPart(nameOf(part)) : null;
}

/** The items it's nested in, innermost first. */
function ancestors(plan: Plan, item: PlanItem): PlanItem[] {
  const out: PlanItem[] = [];
  for (let at = item.parent; at !== null; ) {
    const parent = plan.items[at];
    if (!parent) break;
    out.push(parent);
    at = parent.parent;
  }
  return out;
}
