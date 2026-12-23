// The user's own uncommitted changes in the project folder, in files a merge updates (protocol.md §6
// "Land"). They chose for them before Land started: a commit on their branch, made before the checks so
// that those run on it too, or set aside in a Git stash only while the branch moves, and put back right
// after, whether it moved or not. Both write down what they're about to do first, so recovery finishes it.
// Whatever can't go back stays in the stash, and the record says so until `land.putBack` (put-back.ts).
import { existsSync } from "node:fs";
import {
  applyOwnCommit,
  finishKeep,
  type Git,
  isAncestor,
  makeOwnCommit,
  makeStash,
  ownChanges,
  type PutBack,
  planLand,
  putBack,
  readHead,
  setAside,
} from "@mythra/git";
import type { LandRecord, LandSetAside } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { folderOfBranch, whileStill } from "./branch.ts";
import type { Landable } from "./facts.ts";
import { type LandPatch, LandStop, whyStopped } from "./record.ts";
import { landWords } from "./words.ts";

/** What the Land job (run.ts) gives this: its record and the steps that change it. */
interface Job {
  core: EngineCore;
  git: Git;
  x: Landable;
  land: LandRecord;
  /** What became of the user's own changes, for the last notice. */
  said: string;
  ready(): void;
  update(patch: LandPatch, notice?: string): Promise<void>;
  takeFolder(path: string, target: string): Promise<void>;
  leaveFolder(): Promise<void>;
}

/** "Commit my changes": the files in the way, on the target, before anything else happens. */
export async function commitMine(job: Job, message: string): Promise<void> {
  const { git } = job;
  const { repo } = job.x;
  const { target, source } = job.land;
  const folder = await folderOfBranch(git, repo, target);
  if (!folder) return;
  await job.takeFolder(folder, target);
  try {
    await whileStill(git, repo, async () => {
      const head = await readHead(git, folder);
      const plan = head ? await planLand(git, repo, { target: head, source }) : null;
      if (!head || !plan?.tree) return;
      const own = await ownChanges(git, folder, { head, to: plan.tree });
      if (own.stuck) throw new LandStop(landWords.targetDirtyNow(target, folder));
      // Only what the user was shown as one to commit: an ignored file may hold a secret.
      const paths = own.inTheWay.filter((c) => c.kind !== "ignored").map((c) => c.path);
      if (paths.length === 0) return;
      const made = await makeOwnCommit(git, folder, { head, paths, message });
      if (!made) return;
      job.ready();
      await job.update({ mineCommit: { state: "intent", ...made, folder } });
      try {
        await applyOwnCommit(git, folder, made);
      } catch (err) {
        if ((await readHead(git, folder)) !== made.commit) {
          await job.update({ mineCommit: undefined });
        }
        throw err;
      }
      const said = landWords.mineCommitted(target, made.commit, made.files);
      await job.update({ mineCommit: { state: "done", ...made, folder } }, said);
    });
  } finally {
    await job.leaveFolder();
  }
}

/** "Set them aside": runs `move` with the files in the way in a stash, then puts them back. */
export async function withMineAside(
  job: Job,
  o: { folder: string; from: string; to: string },
  move: () => Promise<void>,
): Promise<void> {
  const { git } = job;
  const { folder, from: head } = o;
  const own = await ownChanges(git, folder, { head, to: o.to });
  const paths = own.stuck ? [] : own.inTheWay.map((c) => c.path);
  const name = landWords.stashName(job.x.branch, job.land.id);
  const made = paths.length > 0 ? await makeStash(git, folder, { head, paths, name }) : null;
  if (!made) return move();
  const before = job.land.setAside ?? [];
  const entry: LandSetAside = { ...made, name, folder, state: "away" };
  await job.update({ setAside: [...before, entry] });
  let sure = false;
  try {
    await setAside(git, folder, made.stash);
    sure = true;
    await move();
  } finally {
    const r = await tryPutBack(job.core, entry, sure);
    job.said = r.said;
    const left = [...before, ...(r.entry ? [r.entry] : [])];
    await job.update({ setAside: left.length > 0 ? left : undefined });
  }
}

interface Returned {
  /** What's still set aside; null when nothing is. */
  entry: LandSetAside | null;
  said: string;
}

/** Puts one back, or says why it stays in the stash. Never throws. */
async function tryPutBack(core: EngineCore, e: LandSetAside, sure = false): Promise<Returned> {
  const { git } = core.ports.land;
  let why: string;
  try {
    const r = await putBack(git, e.folder, e.stash, { sure });
    if (r.as === "back") return { entry: null, said: landWords.mineBack(e.files) };
    if (r.as === "gone") return { entry: null, said: "" };
    why = whyNot(r);
  } catch (err) {
    core.log(`putting back what was set aside in ${e.folder} failed`, err);
    why = landWords.mineStuck(whyStopped(err));
  }
  const entry = { ...e, state: "kept" as const, why };
  return { entry, said: `${landWords.mineKept(e.files, e.name)} ${why}` };
}

export const whyNot = (r: Extract<PutBack, { files: string[] }>): string =>
  r.as === "changed" ? landWords.mineChanged(r.files) : landWords.mineClash(r.files);

/** Engine start: finishes a commit of the user's changes, and puts back what was set aside. */
export async function recoverMine(
  core: EngineCore,
  repo: string,
  land: LandRecord,
): Promise<{ patch: LandPatch; said: string[] }> {
  const { git } = core.ports.land;
  const patch: LandPatch = {};
  const said: string[] = [];
  const c = land.mineCommit;
  if (c?.state === "intent") {
    // The branch has it: only the index may still be behind. Otherwise the changes are where they were.
    const made = await isAncestor(git, repo, c.commit, `refs/heads/${land.target}`)
      .then(async (there) => {
        if (there) await finishKeep(git, c.folder, c);
        return there;
      })
      .catch((err) => {
        core.log(`finishing the commit of the user's changes in ${c.folder} failed`, err);
        return false;
      });
    patch.mineCommit = made ? { ...c, state: "done" } : undefined;
    if (made) said.push(landWords.mineCommitted(land.target, c.commit, c.files));
  }
  if (land.setAside?.some((e) => e.state === "away")) {
    const left: LandSetAside[] = [];
    for (const e of land.setAside) {
      if (e.state !== "away") {
        left.push(e);
        continue;
      }
      const r = existsSync(e.folder)
        ? await whileStill(git, e.folder, () => tryPutBack(core, e)).catch(() => cut(e))
        : cut(e);
      if (r.entry) left.push(r.entry);
      if (r.said) said.push(r.said);
    }
    patch.setAside = left.length > 0 ? left : undefined;
  }
  return { patch, said };
}

function cut(e: LandSetAside): Returned {
  const why = landWords.mineCut;
  return {
    entry: { ...e, state: "kept", why },
    said: `${landWords.mineKept(e.files, e.name)} ${why}`,
  };
}
