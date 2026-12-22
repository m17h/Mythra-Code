// What the model picker's right pane lists: one provider's models, the starred ones, or a search
// across every provider. At most SHOWN rows of a provider at once (OpenRouter lists hundreds).
import { type Model, type Provider, unavailable } from "../composer/binding.ts";
import { providerName } from "../composer/ProviderLogo.tsx";
import type { ModelRef } from "./favorites.ts";

/** At most this many of a provider's models at once; a search narrows the rest. */
export const SHOWN = 40;

export interface ModelRow {
  key: string;
  provider: Provider;
  id: string;
  label: string;
  /** Absent: the provider doesn't list this model (a favorite it dropped). */
  model: Model | undefined;
  /** Why it can't be picked. */
  why: string | undefined;
}

export interface Rows {
  rows: ModelRow[];
  /** How many there are in all, shown or not. */
  total: number;
}

type Models = ReadonlyMap<string, readonly Model[]>;

const rowOf = (provider: Provider, model: Model): ModelRow => ({
  key: `${provider.id}:${model.id}`,
  provider,
  id: model.id,
  label: model.label,
  model,
  why: unavailable(provider),
});

/** A provider's models. The chosen one leads a list too long to show whole, so it's always there. */
export function providerRows(
  provider: Provider,
  models: Models,
  current: string | undefined,
): Rows {
  const list = models.get(provider.id) ?? [];
  const chosen = list.length > SHOWN ? list.find((m) => m.id === current) : undefined;
  const ordered = chosen ? [chosen, ...list.filter((m) => m !== chosen)] : list;
  return { rows: ordered.slice(0, SHOWN).map((m) => rowOf(provider, m)), total: list.length };
}

/**
 * The starred models of the providers offered here, in the order they were starred. One its
 * provider doesn't list stays, greyed, so it can be unstarred.
 */
export function favoriteRows(
  favorites: readonly ModelRef[],
  providers: readonly Provider[],
  models: Models,
): Rows {
  const rows = favorites.flatMap((f): ModelRow[] => {
    const provider = providers.find((p) => p.id === f.provider);
    if (!provider) return [];
    const list = models.get(provider.id);
    const model = list?.find((m) => m.id === f.model);
    if (model) return [rowOf(provider, model)];
    return [
      {
        key: `${provider.id}:${f.model}`,
        provider,
        id: f.model,
        label: f.model,
        model: undefined,
        why: unavailable(provider) ?? (list ? "Not offered right now" : "Loading models…"),
      },
    ];
  });
  return { rows, total: rows.length };
}

/**
 * The models whose id, name or provider's name hold every word typed, in every provider. Those that
 * can be picked come first, and no provider's long list pushes out another's matches.
 */
export function searchRows(query: string, providers: readonly Provider[], models: Models): Rows {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const ordered = [
    ...providers.filter((p) => !unavailable(p)),
    ...providers.filter((p) => unavailable(p)),
  ];
  let total = 0;
  const rows = ordered.flatMap((p) => {
    const found = (models.get(p.id) ?? []).filter((m) => {
      const text = `${m.id} ${m.label} ${providerName(p)}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    total += found.length;
    return found.slice(0, SHOWN).map((m) => rowOf(p, m));
  });
  return { rows, total };
}
