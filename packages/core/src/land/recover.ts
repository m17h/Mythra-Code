// Engine start (lifecycle.md §10.4): a Land still `checking` or `landing` was cut short. Its Git-op
// leases were freed with the others (recovery.ts); here Git says how far it got. A folder left
// between two steps, its files moved and its branch not, is put right first. Then a merge whose
// target has the commit did land, and is recorded so; every other Land becomes `interrupted`, and a
// push or pull request it had only started (`intent`) becomes `unknown`. Nothing is done again and
// nothing is cleaned up or ticked: `land.refresh` looks the push and the pull request up when the user
// asks, and an interrupted Land can be started again. Changes of the user's that were set aside go back.
import { existsSync } from "node:fs";
import { isAncestor, undoCutMove } from "@mythra/git";
import type { LandRecord, ThreadId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { tickAfterLand } from "../plans/tick.ts";
import { folderOfBranch } from "./branch.ts";
import { cutInventory } from "./cleanup.ts";
import { ACTIVE_LAND, attemptOf, type Landable } from "./facts.ts";
import { recoverMine } from "./mine.ts";
import { type LandPatch, landNotice, patchLand } from "./record.ts";
import { landWords } from "./words.ts";

export async function recoverLands(core: EngineCore): Promise<void> {
  const rows = await core.store.all<{ id: ThreadId }>(
    `SELECT id FROM threads WHERE json_extract(doc, '$.land.state') IN ('checking', 'landing')`,
  );
  for (const { id } of rows) {
    await recoverLand(core, id).catch((err) =>
      core.log(`recovering the Land of ${id} failed`, err),
    );
  }
}

async function recoverLand(core: EngineCore, threadId: ThreadId): Promise<void> {
  const actor = core.actor(threadId);
  const { land, view } = (await actor.step((s) => ({ land: s.thread.land, view: s.view }))).value;
  if (!land || !ACTIVE_LAND.has(land.state)) return;
  const x = attemptOf(view, land.push?.branch ?? "");
  // Whatever Git can't answer (the project's folder is gone, say), the Land is still over.
  const found = await (x ? lookAtGit(core, x, land) : Promise.resolve(null)).catch((err) => {
    core.log(`looking at the Land of ${threadId} failed`, err);
    return null;
  });
  const { patch, notice } = found ?? interrupted(land, landWords.interrupted);
  // After the folder is whole again, the user's own changes go back into it.
  const mine = await recoverMine(core, view.project.path, land);
  await actor.step((s) => {
    patchLand(s, land.id, { step: null, ...patch, ...mine.patch });
    landNotice(s, [notice, ...mine.said].join(" "));
  });
  if (land.tickPlan && patch.state === "landed") {
    const landing = { threadId, branch: land.target, commit: patch.commit ?? null };
    await tickAfterLand(core, { taskId: view.thread.taskId, ...landing }, null);
  }
}

type Outcome = { patch: LandPatch; notice: string };

function interrupted(land: LandRecord, error: string): Outcome {
  const push =
    land.push?.state === "intent" ? { ...land.push, state: "unknown" as const } : land.push;
  const pr = land.pr?.state === "intent" ? { ...land.pr, state: "unknown" as const } : land.pr;
  return { patch: { state: "interrupted", push, pr, error }, notice: error };
}

async function lookAtGit(core: EngineCore, x: Landable, land: LandRecord): Promise<Outcome> {
  const { git } = core.ports.land;
  const { target } = land;
  const stuck: string[] = [];
  for (const folder of [x.checkout.path, await folderOfBranch(git, x.repo, target)]) {
    if (!folder || !existsSync(folder)) continue;
    await undoCutMove(git, folder).catch((err) => {
      core.log(`putting back the files of a Land in ${folder} failed`, err);
      stuck.push(folder);
    });
  }
  if (stuck.length > 0) return interrupted(land, landWords.halfMoved(stuck));
  const commit = land.commit ?? land.source;
  if (land.mode !== "merge" || !(await isAncestor(git, x.repo, commit, `refs/heads/${target}`))) {
    return interrupted(land, landWords.interrupted);
  }
  const { cleaned, inventory } = await cutInventory(core, x, land.step === "cleanup");
  return {
    patch: { state: "landed", commit, inventory },
    notice: landWords.landedCut(target, commit, cleaned),
  };
}
