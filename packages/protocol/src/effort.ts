// The effort a new thread starts with (decisions/0017, F14), one rule for every place that starts one.

/** The default effort for new threads until the user sets one (`settings.defaultEffort`). */
export const DEFAULT_EFFORT = "medium";

/** Every level a provider names, from the least thinking to the most. */
const SCALE = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const rank = (level: string) => SCALE.indexOf(level.toLowerCase());

/**
 * `wanted` when the model has it, else the nearest level it does have (of two as near, the lower:
 * never more thinking than was asked for). Null, the model's own default, when it has no levels, or
 * none that can be compared.
 */
export function startingEffort(wanted: string, levels: readonly string[]): string | null {
  if (levels.includes(wanted)) return wanted;
  const at = rank(wanted);
  if (at < 0) return null;
  const known = levels.filter((l) => rank(l) >= 0).sort((a, b) => rank(a) - rank(b));
  let best: string | null = null;
  for (const level of known) {
    if (best === null || Math.abs(rank(level) - at) < Math.abs(rank(best) - at)) best = level;
  }
  return best;
}
