// What ticking a landed item would do right now (`plan.tickPreview`, protocol.md §6 "Plans"). The plan
// is read again from the branch the work landed on, never from the board or the files in a folder,
// and the item is found again in it by what the task kept (packages/plans, identity.ts). Anything
// that isn't exactly what was sent becomes a sentence for the user to decide on. Reads only.
import {
  type CommittedFile,
  type Git,
  isGitError,
  mergedInto,
  readCommittedFile,
  readStatus,
  resolveCommit,
} from "@mythra/git";
import {
  locate,
  openWithin,
  type Plan,
  type PlanItem,
  parsePlan,
  placeOf,
  saysSame,
  tickPatch,
} from "@mythra/plans";
import {
  PLAN_LIMITS,
  type PlanAnchor,
  type PlanTickPreview,
  type Task,
  type TaskId,
  type TaskPlanItem,
  type Thread,
  type ThreadId,
} from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { invalidState, notFound } from "../engine/errors.ts";
import { leaseState, loadLeaseRow } from "../engine/leases.ts";
import { loadProject, loadTask, parseDocs } from "../engine/rows.ts";
import { folderOfBranch } from "../land/branch.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import type { Store } from "../store/store.ts";
import { decodeText } from "./files.ts";
import { landedAttempt } from "./links.ts";
import { planWords } from "./words.ts";

export type PlanTask = Task & { planItem: TaskPlanItem };

/** Where a task's work landed. */
export interface Landing {
  threadId: ThreadId;
  /** The local branch. */
  branch: string;
  /** The commit that landed. */
  commit: string | null;
  /** The pull request it landed by, in words: `pull request #12`. */
  pr?: string;
  /**
   * Land itself is asking. `planned`: the tree the branch will have; nothing moved yet. `landed`:
   * the branch has the work, and Land holds the folder before anything is written there.
   */
  during?: { planned: string } | "landed";
}

/** What `plan.tick` writes: `items` ticked in `file` as `tip` has it. */
export interface TickWrite {
  repo: string;
  branch: string;
  tip: string;
  /** Where the branch is checked out. */
  folder: string | null;
  path: string;
  file: CommittedFile;
  text: string;
  item: PlanItem;
  items: PlanItem[];
}

export interface TickFacts {
  preview: PlanTickPreview;
  /** Null unless the preview is `ready` or `decision`, and while Land only plans. */
  write: TickWrite | null;
}

export async function planTask(store: Store, taskId: TaskId): Promise<PlanTask> {
  const task = await loadTask(store, taskId);
  if (!task) throw notFound("task", taskId);
  if (!task.planItem) throw invalidState("notFromPlan", planWords.notFromPlan);
  return task as PlanTask;
}

export async function landingOf(store: Store, taskId: TaskId): Promise<Landing | null> {
  const attempts = parseDocs<Thread>(
    await store.all("SELECT doc FROM threads WHERE task_id = ?", [taskId]),
  );
  const thread = landedAttempt(attempts);
  const land = thread?.land;
  if (!thread || !land) return null;
  const n = land.pr?.number;
  return {
    threadId: thread.id,
    branch: land.target,
    commit: land.commit ?? null,
    ...(land.mode === "pr" && { pr: n === undefined ? "the pull request" : `pull request #${n}` }),
  };
}

/** `plan.tickPreview`. */
export async function previewTick(
  core: EngineCore,
  p: { taskId: TaskId; item?: string },
): Promise<PlanTickPreview> {
  const task = await planTask(core.store, p.taskId);
  return (await tickFacts(core, task, await landingOf(core.store, task.id), p.item)).preview;
}

/** `pick`: the user's choice among several items that could be it. */
export async function tickFacts(
  core: EngineCore,
  task: PlanTask,
  landing: Landing | null,
  pick?: string,
): Promise<TickFacts> {
  const { path, item: sent, settled } = task.planItem;
  const answer = answerFor(task, landing);
  if (settled?.as === "ticked") return answer("ticked");
  if (settled) return answer("blocked", { reasons: [planWords.leftOpen] });
  if (!landing) return answer("blocked", { reasons: [planWords.notLanded] });
  const no = (reason: string) => answer("blocked", { reasons: [reason] });

  const { branch } = landing;
  const git = core.ports.land.git;
  const project = await loadProject(core.store, task.projectId);
  if (project?.state !== "ready") return no(planWords.noFolder);
  const repo = project.path;
  const tip = await resolveCommit(git, repo, `refs/heads/${branch}`).catch(() => null);
  if (!tip) return no(planWords.branchGone(branch));
  const reasons: string[] = [];
  if (!landing.during && !(await holds(git, repo, landing, tip))) {
    // A squash merge whose lines changed again since can't be told from one that isn't here yet.
    if (landing.pr === undefined) return no(planWords.workGone(branch));
    reasons.push(planWords.prNotSeen(branch, landing.pr));
  }

  const planned = typeof landing.during === "object" ? landing.during.planned : null;
  const read = { commit: planned ?? tip, path, maxBytes: PLAN_LIMITS.fileBytes };
  const file = await readCommittedFile(git, repo, read).catch((err) => {
    if (isGitError(err, "output-too-large")) return "tooLarge" as const;
    throw err;
  });
  if (file === "tooLarge") return no(planWords.unreadable(path, "tooLarge"));
  if (!file) return no(planWords.fileNotThere(path, branch));
  const text = decodeText(file.bytes);
  if (text === null) return no(planWords.unreadable(path, "notText"));

  const plan = parsePlan(text);
  const at = locate(plan, sent);
  if (at.state === "missing") return no(planWords.itemGone(path, branch));
  let item: PlanItem;
  if (at.state === "found") item = at.item;
  else {
    const picked = at.items.find((i) => i.key === pick);
    if (at.items.every((i) => i.checked)) return answer("ticked");
    if (!picked) {
      const choices = at.items.map((i) => ({ ...shown(i), checked: i.checked }));
      return answer("choose", { reasons: [planWords.several], choices });
    }
    item = picked;
    reasons.push(planWords.picked);
  }
  if (item.checked) return answer("ticked", { item: shown(item) });
  reasons.push(...differences(plan, item, sent));
  const items = [item, ...openWithin(plan, item)];
  if (items.length > 1) reasons.push(planWords.openParts(items.length - 1));
  if (landing.pr !== undefined) reasons.push(planWords.localOnly(branch));

  const folder = await folderOfBranch(git, repo, branch);
  if (folder && (await readStatus(git, folder, [path])).length > 0) {
    return no(planWords.dirty(path));
  }
  if (folder && !landing.during && (await busy(core, folder))) {
    return no(planWords.folderBusy(branch));
  }
  const facts = answer(reasons.length > 0 ? "decision" : "ready", {
    reasons,
    item: shown(item),
    was: saysSame(item, sent) ? null : sent.text,
    patch: tickPatch(path, text, items),
  });
  if (planned) return facts;
  return { ...facts, write: { repo, branch, tip, folder, path, file, text, item, items } };
}

/** Whether the branch still has the work that landed on it. */
async function holds(git: Git, repo: string, landing: Landing, tip: string): Promise<boolean> {
  if (!landing.commit) return false;
  const how = await mergedInto(git, repo, { tip: landing.commit, target: tip }).catch(() => null);
  return how !== null;
}

async function busy(core: EngineCore, folder: string): Promise<boolean> {
  const identity = await core.ports.git.realPath(folder);
  return leaseState(await loadLeaseRow(core.store, identity)).state !== "free";
}

/** What isn't as it was when the item was sent. */
function differences(plan: Plan, item: PlanItem, sent: PlanAnchor): string[] {
  const out: string[] = [];
  if ((item.id ?? undefined) !== sent.id) out.push(planWords.renamed(sent.id, item.id));
  if (!saysSame(item, sent)) out.push(planWords.reworded);
  if (out.length === 0 && item.digest !== sent.digest) out.push(planWords.notesChanged);
  const place = placeOf(plan, item);
  if (place !== sent.place) out.push(planWords.moved(sent.place, place));
  return out;
}

const shown = ({ key, id, text, line }: PlanItem) => ({ key, id, text, line });

/** Builds answers for one task; `previewId` covers everything the user is shown. */
function answerFor(task: PlanTask, landing: Landing | null) {
  return (
    state: PlanTickPreview["state"],
    o: Partial<PlanTickPreview> = {},
  ): { preview: PlanTickPreview; write: null } => {
    const preview = {
      taskId: task.id,
      path: task.planItem.path,
      branch: landing?.branch ?? null,
      state,
      reasons: [],
      item: null,
      was: null,
      patch: null,
      choices: [],
      ...o,
    };
    const previewId = `pt1_${sha256Hex(canonicalJson(preview)).slice(0, 32)}`;
    return { preview: { ...preview, previewId }, write: null };
  };
}
