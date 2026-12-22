// What a Receipt's checks say now (M4.2). The Receipt itself never changes; a check run again since
// then shows its newer result in the old one's place, and results from before the files changed are
// drawn as ghosts with their reason. Reproduction checks have a section of their own (repro.ts).
import type { EntityOf } from "@mythra/client";
import { isLive } from "../done-when/model.ts";

type CheckRun = EntityOf<"checkRun">;
type Receipt = EntityOf<"receipt">;

/** Newest first: a run still going, then by when it ended. */
const later = (a: CheckRun, b: CheckRun): boolean =>
  isLive(a) !== isLive(b) ? isLive(a) : (a.endedAt ?? "") > (b.endedAt ?? "");

/** One run per check: the Receipt's, or the one after it. `runs` are the attempt's. */
export function runsNow(
  receipt: Pick<Receipt, "checkRunIds" | "createdAt">,
  runs: readonly CheckRun[],
): CheckRun[] {
  const listed = new Set<string>(receipt.checkRunIds);
  const byCheck = new Map<string, CheckRun>();
  // The Receipt's own come first and keep their order.
  for (const id of listed) {
    const run = runs.find((r) => r.id === id);
    if (run) byCheck.set(run.checkId, run);
  }
  for (const r of runs) {
    if (listed.has(r.id) || r.kind === "reproduction" || r.status === "cancelled") continue;
    if (!isLive(r) && (r.endedAt ?? "") <= receipt.createdAt) continue;
    const have = byCheck.get(r.checkId);
    if (!have || later(r, have)) byCheck.set(r.checkId, r);
  }
  return [...byCheck.values()];
}

/** The files (or, for a run, its check) changed since. */
export const isStale = (x: { freshness?: Receipt["freshness"] | undefined }): boolean =>
  x.freshness?.state === "stale";
