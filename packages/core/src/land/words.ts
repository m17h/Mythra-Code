// What Land tells the user: refusals, timeline notices and the reasons it stopped. Plain sentences
// the UI shows as they are.
const short = (oid: string) => oid.slice(0, 7);

function list(paths: readonly string[], max = 3): string {
  const shown = paths.slice(0, max).join(", ");
  return paths.length > max ? `${shown} and ${paths.length - max} more` : shown;
}

export const landWords = {
  notOpen: "Only an open attempt can land.",
  child: "A sub-agent's work lands from its parent's thread.",
  notWorktree:
    "Land is for an attempt in its own worktree. This one works in your project folder, so Keep already put it on your branch.",
  removed: "This attempt's worktree was removed.",
  notReady: "This attempt's worktree isn't ready.",
  notKept: "Keep the attempt first: Land starts from the kept commit.",
  running: "Land is already running for this attempt.",
  prAlreadyOpen: (url: string) => `A pull request is already open for this kept commit: ${url}`,
  moved: "The attempt has commits after Keep. Keep it again, then Land.",
  /** Its own folder, not the user's: files that were uncommitted before the task, or changed after Keep. */
  dirty: (folder: string, paths: readonly string[]) =>
    `The attempt's folder has files that aren't in the kept commit: ${list(paths)}. They won't land, and Mythra leaves them alone. Stash them in ${folder} (git stash -u) rather than commit them there, then Land.`,
  detached: "Your project folder isn't on a branch, so there's no branch to merge into.",
  targetGone: (target: string) =>
    `This task started from ${target}, and that branch isn't here any more. Bring it back to land there.`,
  upToDate: (target: string) => `${target} already has everything in this attempt.`,
  noRemote: "This project has no remote to push to.",
  notGitHub: (remote: string) =>
    `The remote ${remote} isn't on GitHub, so there's no pull request to open there.`,
  signIn: "Sign in to GitHub in Mythra to open pull requests.",
  noRemoteBase: (remote: string, base: string) =>
    `${remote} has no branch ${base} to open a pull request into.`,
  folderBusy: (target: string) =>
    `A turn is running in your project folder, so ${target} wasn't changed. Land again when it ends.`,
  targetDirty: (target: string, why: string) =>
    `Your uncommitted changes in the project folder touch files this would update, so ${target} wasn't changed (${why}). Commit or stash them, then Land again.`,
  /** Where the user can choose: a merge. */
  targetDirtyNow: (target: string, why: string) =>
    `You changed files in the project folder that this would update, so ${target} wasn't changed (${why}). Land again to commit your changes or set them aside.`,
  targetMoved: (target: string) =>
    `${target} moved while Land was running, so it wasn't changed. Land again to include the new commits.`,
  pushRejected: (remote: string, branch: string) =>
    `${remote}/${branch} changed since Land looked, so nothing was pushed. Land again.`,
  pushUnknown: (remote: string) =>
    `The push didn't finish in time and ${remote} couldn't confirm it. Check again before pushing.`,
  prUnknown:
    "GitHub didn't say whether it opened the pull request. Check again before opening another.",
  merging: "This pull request is being merged already.",

  // The user's own uncommitted changes in the project folder.
  mineInTheWay: (paths: readonly string[]) =>
    `You have uncommitted changes in files this would update (${list(paths)}). Choose whether to commit them or set them aside.`,
  mineMerging:
    "Your project folder is in the middle of a merge, cherry-pick or revert. Finish or cancel it first.",
  mineRepository: (path: string) =>
    `${path} in your project folder is a Git repository of its own, where this would add files. Move it first.`,
  mineIgnored: (paths: readonly string[]) =>
    `Git is told to ignore ${list(paths)}, so Mythra won't commit ${paths.length === 1 ? "it" : "them"}.`,
  stashName: (branch: string, landId: string) =>
    `Mythra: your changes, set aside to land ${branch} (${landId.slice(-8)})`,
  mineCommitted: (target: string, commit: string, paths: readonly string[]) =>
    `Committed your changes to ${list(paths)} on ${target} as ${short(commit)}.`,
  mineBack: (paths: readonly string[]) => `Your changes to ${list(paths)} are back.`,
  mineClash: (paths: readonly string[]) =>
    `What's in the project now changes the same lines in ${list(paths)}.`,
  mineChanged: (paths: readonly string[]) =>
    paths.length === 0
      ? "The files couldn't be written."
      : `${list(paths)} changed since. Commit or undo that first.`,
  mineStuck: (why: string) => `They couldn't be put back: ${why}`,
  mineCut: "The engine stopped before they could be put back.",
  mineKept: (paths: readonly string[], name: string) =>
    `Your changes to ${list(paths)} aren't back yet. They're safe in the Git stash "${name}": choose Put them back on the Receipt.`,
  mineMarked: (paths: readonly string[], name: string) =>
    `Your changes are back. ${list(paths)} ${paths.length === 1 ? "has" : "have"} both versions, marked with <<<<<<< and >>>>>>>: keep what you want and delete the marks. The Git stash "${name}" still has yours as ${paths.length === 1 ? "it was" : "they were"}.`,
  mineGone:
    "Those changes aren't in Git's stash any more, so there was nothing to put back. They were put back or removed outside Mythra.",
  mineNothing: "There's nothing set aside to put back.",

  // Timeline notices.
  conflict: (target: string, paths: readonly string[], committed = false) =>
    `Land stopped: ${target} and this attempt change the same lines in ${paths.length === 1 ? "1 file" : `${paths.length} files`} (${list(paths)}). ${committed ? "Your commit stays, and nothing was merged." : "Nothing was changed."}`,
  checksFailed: (failed: readonly string[], merged: string | null) =>
    `Land stopped: ${failed.length === 1 ? "a check" : `${failed.length} checks`} didn't pass (${list(failed)}). Nothing landed.${merged ? ` The attempt now includes ${merged}'s latest commits, merged so the checks ran on what would land.` : ""}`,
  landed: (target: string, commit: string, cleaned: boolean) =>
    `Landed in ${target} as ${short(commit)}.${cleaned ? " The worktree and its branch were removed." : " The worktree was kept (see What was kept)."}`,
  alreadyIn: (target: string, cleaned: boolean) =>
    `${target} already had this attempt, so nothing was merged.${cleaned ? " The worktree and its branch were removed." : ""}`,
  prOpened: (n: number, base: string, existed: boolean) =>
    existed
      ? `Pushed to pull request #${n} into ${base}.`
      : `Opened pull request #${n} into ${base}.`,
  prMerged: (n: number, update: string, cleaned: boolean) =>
    `Pull request #${n} merged. ${update}${cleaned ? " The worktree and its branch were removed." : " The worktree was kept (see What was kept)."}`,
  mergeUnknown: (n: number) =>
    `GitHub didn't say whether it merged pull request #${n}. Check it again before you merge it.`,
  prMergedEarlier: (n: number) =>
    `Pull request #${n} merged with this attempt's earlier commit, not this one. Land again to add it.`,
  prClosed: (n: number) => `Pull request #${n} was closed without merging. Nothing was cleaned up.`,
  failed: (why: string) => `Land stopped: ${why}`,
  interrupted: "Land was interrupted when the engine stopped. Check the attempt, then Land again.",
  halfMoved: (folders: readonly string[]) =>
    `Land was interrupted when the engine stopped, while it was updating files in ${folders.join(" and ")}. They couldn't be put back, because they were changed since or Git has the folder locked, and show as uncommitted changes there.`,
  landedCut: (target: string, commit: string, gone: boolean) =>
    `Landed in ${target} as ${short(commit)}, just before the engine stopped.${gone ? " The worktree was removed." : " The worktree was kept (see What was kept)."}`,
  checksStopped:
    "The checks were stopped before they finished, so nothing landed. Land again to rerun them.",
};

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
