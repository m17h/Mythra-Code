// Helpers shared by the lifecycle table tests and invariant tests. Not imported by engine code.
import type { Step } from "./types.ts";

/** Unwraps a step that must succeed; fails the test with the rejection otherwise. */
export function must<S, F>(step: Step<S, F>): { state: S; effects: readonly F[] } {
  if (!step.ok) throw new Error(`unexpected rejection: ${JSON.stringify(step.rejection)}`);
  return step;
}

export function types(effects: readonly { readonly type: string }[]): string[] {
  return effects.map((e) => e.type);
}

export interface Edge<S, E, F> {
  readonly from: S;
  readonly event: E;
  readonly step: Step<S, F>;
}

/**
 * Breadth-first enumeration of every state reachable from `seeds` through `alphabet`.
 * Returns the reachable states and every (state, event) pair tried, accepted or rejected.
 */
export function explore<S, E, F>(
  seeds: readonly S[],
  alphabet: (s: S) => readonly E[],
  reduce: (s: S, e: E) => Step<S, F>,
  limit = 20_000,
): { states: S[]; edges: Edge<S, E, F>[] } {
  const seen = new Map<string, S>();
  const queue: S[] = [];
  for (const s of seeds) {
    const k = JSON.stringify(s);
    if (!seen.has(k)) {
      seen.set(k, s);
      queue.push(s);
    }
  }
  const edges: Edge<S, E, F>[] = [];
  while (queue.length > 0) {
    const s = queue.shift() as S;
    for (const e of alphabet(s)) {
      const step = reduce(s, e);
      edges.push({ from: s, event: e, step });
      if (!step.ok) continue;
      const k = JSON.stringify(step.state);
      if (!seen.has(k)) {
        if (seen.size >= limit) throw new Error("state space larger than expected");
        seen.set(k, step.state);
        queue.push(step.state);
      }
    }
  }
  return { states: [...seen.values()], edges };
}
