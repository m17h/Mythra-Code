// Another Git command (an editor's, the user's own) has a checkout's index for a moment. Git refuses
// before it does anything then, so asking again is safe, and it isn't a change of the user's in the way.
import { existsSync, statSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { GitError } from "./errors.ts";

/** How long another Git command may have the index. One that has it for longer was likely killed. */
export const INDEX_BUSY_MS = 3_000;

/** When to stop waiting for this lock: at once for one that has been there for `busyMs` already. */
export function lockDeadline(lock: string, busyMs: number, now = Date.now()): number {
  const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? now;
  return Math.min(since, now) + busyMs;
}

/** The checkout's own index lock Git ran into, or null. A snapshot's index has another name. */
export function lockIn(stderr: string): string | null {
  return /Unable to create '(.*[\\/]index\.lock)': File exists/.exec(stderr)?.[1] ?? null;
}

/** The error for a command that found this lock: it did nothing. */
export function indexLocked(lockFile: string, stderr: string, args?: readonly string[]): GitError {
  return new GitError(
    "index-locked",
    `Another Git command is using this folder, or one that was stopped left its lock behind (${lockFile}).`,
    { stderr, lockFile, ...(args ? { args } : {}) },
  );
}

/**
 * Runs a command that writes the index, again while another one has it. Throws `index-locked`, with
 * nothing done, when that one doesn't end. `run` accepts Git's exit code 128. In between it looks at the
 * lock itself: asking Git each time would start dozens of processes.
 * quirk: PLATFORM-062
 */
export async function onceIndexIsFree<T extends { code: number; stderr: string }>(
  run: () => Promise<T>,
  busyMs = INDEX_BUSY_MS,
): Promise<T> {
  for (let until = Number.POSITIVE_INFINITY; ; ) {
    const r = await run();
    const lock = r.code === 0 ? null : lockIn(r.stderr);
    if (lock === null) return r;
    until = Math.min(until, lockDeadline(lock, busyMs));
    if (Date.now() >= until) throw indexLocked(lock, r.stderr);
    do await sleep(50);
    while (existsSync(lock) && Date.now() < until);
  }
}
