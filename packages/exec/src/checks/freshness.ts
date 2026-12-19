// Freshness of a check result (lifecycle.md §9.3), as a pure function.
import { isStale } from "@mythra/git";
import type { CheckDefinition, Freshness } from "@mythra/protocol";

export interface FreshnessResult {
  /** `treeIdentity` of the tree the check ran on. */
  treeIdentity: string;
  checkVersion: number;
}

export interface FreshnessNow {
  /** The attempt's live tree identity, or null while it is being recomputed. */
  treeIdentity: string | null;
  definition: Pick<CheckDefinition, "version" | "state">;
}

export function checkFreshness(result: FreshnessResult, now: FreshnessNow): Freshness {
  if (now.treeIdentity === null) return { state: "unknown" };
  const reasons: ("treeChanged" | "definitionChanged")[] = [];
  if (isStale(result.treeIdentity, now.treeIdentity)) reasons.push("treeChanged");
  if (now.definition.version !== result.checkVersion || now.definition.state !== "approved") {
    reasons.push("definitionChanged");
  }
  return reasons.length ? { state: "stale", reasons } : { state: "current" };
}
