// Which task a check runs for, and whether a result still holds (lifecycle.md §9.3, §9.4). Pure.
import type { CheckDefinition, Freshness, StaleReason } from "@mythra/protocol";

/** A check made for one task's done criterion runs only for that task's attempts (§9.4). */
export function checkRunsFor(d: Pick<CheckDefinition, "taskId">, taskId: string | null): boolean {
  return d.taskId === undefined || d.taskId === taskId;
}

// ── §9.3 Freshness [M4.2]: a pure function of the trees and versions ───────────────────────────

/** What a result was made for, and how that is now. A Receipt has only its tree. */
export interface FreshnessInput {
  /** The attempt's files now; null while they're being read, or when they can't be. */
  readonly liveTree: string | null;
  readonly resultTree: string;
  /** A check run, or a verdict that came from one. */
  readonly check?: {
    readonly ranVersion: number;
    readonly version: number;
    readonly state: CheckDefinition["state"];
  };
  /** A verdict. */
  readonly criterion?: { readonly judgedVersion: number; readonly version: number };
  readonly reproduction?: { readonly baseResultTree: string; readonly taskBaseTree: string };
}

export function freshness(i: FreshnessInput): Freshness {
  // Every reason that applies is kept, so the UI can say why.
  const reasons: StaleReason[] = [];
  if (i.liveTree !== null && i.liveTree !== i.resultTree) reasons.push("treeChanged");
  if (i.check && (i.check.version !== i.check.ranVersion || i.check.state !== "approved")) {
    reasons.push("definitionChanged");
  }
  if (i.criterion && i.criterion.version !== i.criterion.judgedVersion) {
    reasons.push("criterionChanged");
  }
  if (i.reproduction && i.reproduction.baseResultTree !== i.reproduction.taskBaseTree) {
    reasons.push("baseChanged");
  }
  if (reasons.length > 0) return { state: "stale", reasons };
  return { state: i.liveTree === null ? "unknown" : "current" };
}
