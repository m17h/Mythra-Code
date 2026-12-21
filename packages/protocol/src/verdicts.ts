// Which verdict counts, and what "done" means (protocol.md §5.4, lifecycle.md §9.4). The engine and
// every client decide it here, so an override, a claim or a stale pass can't read as done anywhere.
import type { Criterion, CriterionEvaluation } from "./entities/tasks.ts";

type Judged = Pick<Criterion, "id" | "version">;

const isCurrent = (criterion: Judged, verdict: CriterionEvaluation): boolean =>
  verdict.freshness.state === "current" && verdict.criterionVersion === criterion.version;

const isLater = (a: CriterionEvaluation, b: CriterionEvaluation): boolean =>
  a.at === b.at ? a.id > b.id : a.at > b.at;

/** Higher counts first: evidence over a claim, then current over unknown over stale. */
function weight(criterion: Judged, verdict: CriterionEvaluation): number {
  const evidence = verdict.status === "claimed" ? 0 : 3;
  if (isCurrent(criterion, verdict)) return evidence + 2;
  return evidence + (verdict.freshness.state === "stale" ? 0 : 1);
}

/**
 * The verdict that counts for a criterion on one attempt, or null when it has none. Revoked ones
 * are out, an agent's claim counts only when there's nothing else, a current one beats a stale one,
 * and then the latest wins.
 */
export function verdictOf(
  criterion: Judged,
  evaluations: Iterable<CriterionEvaluation>,
  threadId: string,
): CriterionEvaluation | null {
  let best: CriterionEvaluation | null = null;
  for (const e of evaluations) {
    if (e.criterionId !== criterion.id || e.threadId !== threadId || e.revokedAt) continue;
    const by = best ? weight(criterion, e) - weight(criterion, best) : 1;
    if (by > 0 || (by === 0 && best && isLater(e, best))) best = e;
  }
  return best;
}

/**
 * The only test of "done": passed or signed off, for the files and the criterion as they are now.
 * An override, a claim, a stale pass and an unknown one are never met.
 */
export function isMet(criterion: Judged, verdict: CriterionEvaluation | null): boolean {
  if (!verdict || verdict.revokedAt || !isCurrent(criterion, verdict)) return false;
  return verdict.status === "passed" || verdict.status === "signedOff";
}
