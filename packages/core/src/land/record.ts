// The thread's Land record (`Thread.land`), its timeline notices and its Git-op leases. All of it
// changes only inside the thread's actor, so a Land's state commits with the thread's revision.
import { GhError, isGitError } from "@mythra/git";
import type { Checkout, LandRecord } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { releaseGitOp } from "../engine/git-ops.ts";
import type { ThreadStep } from "../engine/view.ts";

type Fixed = "id" | "mode" | "target" | "source" | "startedAt";
/** Fields to set; one given as `undefined` is removed. */
export type LandPatch = { [K in Exclude<keyof LandRecord, Fixed>]?: LandRecord[K] | undefined };

/** A stop Land reports in words: nothing more happens, and `message` says why. */
export class LandStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LandStop";
  }
}

/** Merges `patch` into the thread's Land `landId`; null when the thread has another one now. */
export function patchLand(s: ThreadStep, landId: string, patch: LandPatch): LandRecord | null {
  const cur = s.thread.land;
  if (!cur || cur.id !== landId) return null;
  const next = { ...cur, ...patch, updatedAt: s.at } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  s.view.thread = { ...s.thread, land: next as LandRecord };
  return next as LandRecord;
}

export function landNotice(s: ThreadStep, text: string, lock?: string): void {
  s.addItem({ type: "notice", turnId: null, notice: "land", text, ...(lock ? { lock } : {}) });
}

/** Frees the Git-op lease `opId` (a Land) took on a checkout, if it still holds it, and wakes waiters. */
export function releaseLand(
  core: EngineCore,
  s: ThreadStep,
  c: Checkout,
  opId: string,
): Promise<void> {
  return releaseGitOp(s, core.store, c, opId, (id) => core.wakeLeaseWaiters(id));
}

/** Whether signing in to GitHub in Mythra is what `err` asks for. */
export const landNeedsSignIn = (err: unknown): boolean =>
  isGitError(err, "github-sign-in") || (err instanceof GhError && err.code === "signIn");

/** What the user can do about `err` where it's shown: sign in to GitHub, or trust the project. */
export const landWayOn = (err: unknown): LandPatch => ({
  signIn: landNeedsSignIn(err) ? true : undefined,
  trust: isGitError(err, "untrusted") ? true : undefined,
});

/** Why a step failed, in a sentence for the notice. */
export function whyStopped(err: unknown): string {
  if (err instanceof LandStop) return err.message;
  const text = err instanceof Error ? err.message : String(err);
  const why = isGitError(err) ? text.replace(/^git \S+: /, "Git said: ") : text;
  return why.endsWith(".") ? why : `${why}.`;
}
