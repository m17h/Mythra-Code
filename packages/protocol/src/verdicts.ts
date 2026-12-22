// Which verdict counts, and what "done" means (protocol.md §5.4, lifecycle.md §9.4). The engine and
// every client decide it here, so an override, a claim or a stale pass can't read as done anywhere.

/** What these read of a `Criterion` and a `CriterionEvaluation`: a client's tolerant copies fit too. */
interface Judged {
  id: string;
  version: number;
}
interface Verdict {
  id: string;
  criterionId: string;
  criterionVersion: number;
  threadId: string;
  status: string;
  freshness: { state: string };
  at: string;
  revokedAt?: string | undefined;
}

const isCurrent = (criterion: Judged, verdict: Verdict): boolean =>
  verdict.freshness.state === "current" && verdict.criterionVersion === criterion.version;

const isLater = (a: Verdict, b: Verdict): boolean => (a.at === b.at ? a.id > b.id : a.at > b.at);

/** Higher counts first: evidence over a claim, then one that's current over the rest. */
const weight = (criterion: Judged, verdict: Verdict): number =>
  (verdict.status === "claimed" ? 0 : 2) + (isCurrent(criterion, verdict) ? 1 : 0);

/**
 * The verdict that counts for a criterion on one attempt, or null when it has none. Revoked ones
 * are out, an agent's claim counts only when there's nothing else, a current one beats the others,
 * and then the latest wins. The engine keeps `freshness` exact for the ones this can pick.
 */
export function verdictOf<V extends Verdict>(
  criterion: Judged,
  evaluations: Iterable<V>,
  threadId: string,
): V | null {
  let best: V | null = null;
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
export function isMet(criterion: Judged, verdict: Verdict | null): boolean {
  if (!verdict || verdict.revokedAt || !isCurrent(criterion, verdict)) return false;
  return verdict.status === "passed" || verdict.status === "signedOff";
}
