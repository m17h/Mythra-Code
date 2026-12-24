// The private refs a fetch uses for a moment.

/**
 * Where `fetchBranch` puts what it fetched, for a moment: `<time, base 36>-<random>`. One that an engine
 * left when it was ended goes with old snapshots (`staleFetchRef`).
 */
export const FETCH_REF_PREFIX = "refs/mythra/fetch/";
const FETCH_REF_STALE_MS = 60 * 60_000;

/** Whether no fetch can need this ref any more. Names without a time are from before they had one. */
export function staleFetchRef(ref: string, now: number): boolean {
  if (!ref.startsWith(FETCH_REF_PREFIX)) return false;
  const at = /^([0-9a-z]+)-/.exec(ref.slice(FETCH_REF_PREFIX.length))?.[1];
  return at === undefined || now - Number.parseInt(at, 36) > FETCH_REF_STALE_MS;
}
