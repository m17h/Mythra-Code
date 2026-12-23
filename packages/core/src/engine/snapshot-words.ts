// Why a turn's Git snapshot failed and what that costs, in plain sentences the UI shows as they are.
import { isGitError } from "@mythra/git";

export const snapshotWords = {
  turnStart: (why: string) =>
    `Undo won't be able to restore this turn: Mythra couldn't save the files before it started. It won't have a Receipt either. ${why}`,
  // The files from before it are saved, so Undo is still offered, but can't tell whose a change is.
  turnEnd: (why: string) =>
    `Undo won't be able to restore exactly this turn: Mythra couldn't save the files when it ended, so changes made after it would be undone too, and it has no Receipt. ${why}`,
};

/** What Git prints, and what that means for someone who doesn't use Git by hand. */
const MEANINGS: readonly (readonly [RegExp, (m: RegExpExecArray) => string])[] = [
  [/No space left on device|not enough space on the disk/i, () => "The disk is full."],
  [
    /open\("(.*)"\): Permission denied/,
    (m) => `Another program has ${m[1]} open, or you can't read it.`,
  ],
  [
    /insufficient permission for adding an object|unable to (?:write|create).*: Permission denied/i,
    () => "Git can't write to this project's .git folder.",
  ],
  [
    /detected dubious ownership/i,
    () => "Git doesn't trust this folder, because it belongs to another user on this computer.",
  ],
  [
    /object file .* is empty|loose object .* is corrupt|bad object|index file corrupt|bad (?:index file|signature)/i,
    () => "This project's Git data is damaged. Running git fsck in it shows what's wrong.",
  ],
];

export function whySnapshotFailed(err: unknown): string {
  if (isGitError(err)) {
    if (err.code === "timeout") return "Git took too long.";
    if (err.code === "spawn-failed") return "Git couldn't be started. Check that it's installed.";
    if (err.code === "not-a-repo") return "The folder isn't a Git repository anymore.";
    for (const [pattern, words] of MEANINGS) {
      const m = pattern.exec(err.stderr);
      if (m) return words(m);
    }
    return sentence(err.message.replace(/^git \S+: (?:(?:error|fatal): )?/, "Git said: "));
  }
  if ((err as NodeJS.ErrnoException | null)?.code === "ENOSPC") return "The disk is full.";
  return sentence(err instanceof Error ? err.message : String(err));
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
