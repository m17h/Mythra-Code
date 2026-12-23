// Another Git command (an editor's, the user's own) has a checkout's index for a moment. Git refuses
// before it does anything then, so asking again is safe, and it isn't a change of the user's in the way.
import { setTimeout as sleep } from "node:timers/promises";
import { GitError } from "./errors.ts";
import type { RunResult } from "./run.ts";

/** How long another Git command may have the index. One that has it for longer was likely killed. */
export const INDEX_BUSY_MS = 3_000;

const locked = (r: RunResult) =>
  r.code !== 0 && /Unable to create '.*index\.lock': File exists/.test(r.stderr);

/**
 * Runs a command that writes the index, again while another one has it. Throws `index-locked`, with
 * nothing done, when that one doesn't end. `run` accepts Git's exit code 128.
 * quirk: PLATFORM-062
 */
export async function onceIndexIsFree(
  run: () => Promise<RunResult>,
  busyMs = INDEX_BUSY_MS,
): Promise<RunResult> {
  for (const until = Date.now() + busyMs; ; ) {
    const r = await run();
    if (!locked(r)) return r;
    if (Date.now() >= until) {
      const file = /Unable to create '(.*index\.lock)'/.exec(r.stderr)?.[1] ?? "index.lock";
      throw new GitError(
        "index-locked",
        `Another Git command is using this folder. If none is running, one that was stopped left ${file} behind: delete that file, then try again.`,
        { stderr: r.stderr },
      );
    }
    await sleep(50);
  }
}
