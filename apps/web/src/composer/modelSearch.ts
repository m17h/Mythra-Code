// A long model list (OpenRouter lists hundreds) gets a search field in the model picker: the models
// whose id or name holds every word typed, at most SHOWN rows at once. With nothing typed, the
// chosen model comes first so the menu opens on it.
import type { Model } from "./binding.ts";

/** Lists longer than this get a search field. */
export const SEARCH_FROM = 12;
/** At most this many rows at once; typing narrows the rest. */
export const SHOWN = 40;

export function searchModels(
  list: readonly Model[],
  query: string,
  current: string | undefined,
): { shown: Model[]; matches: number } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    const chosen = list.find((m) => m.id === current);
    const ordered = chosen ? [chosen, ...list.filter((m) => m !== chosen)] : [...list];
    return { shown: ordered.slice(0, SHOWN), matches: list.length };
  }
  const matches = list.filter((m) => {
    const text = `${m.id} ${m.label}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return { shown: matches.slice(0, SHOWN), matches: matches.length };
}
