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
  dirty: (paths: readonly string[]) =>
    `The attempt's folder has uncommitted changes (${list(paths)}). Keep or discard them first.`,
  detached: "Your project folder isn't on a branch, so there's no branch to merge into.",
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
  targetMoved: (target: string) =>
    `${target} moved while Land was running, so it wasn't changed. Land again to include the new commits.`,
  pushRejected: (remote: string, branch: string) =>
    `${remote}/${branch} changed since Land looked, so nothing was pushed. Land again.`,
  pushUnknown: (remote: string) =>
    `The push didn't finish in time and ${remote} couldn't confirm it. Check again before pushing.`,
  prUnknown:
    "GitHub didn't say whether it opened the pull request. Check again before opening another.",
  merging: "This pull request is being merged already.",

  // Timeline notices.
  conflict: (target: string, paths: readonly string[]) =>
    `Land stopped: ${target} and this attempt change the same lines in ${paths.length === 1 ? "1 file" : `${paths.length} files`} (${list(paths)}). Nothing was changed.`,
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
