// The user's starred models (`settings.favoriteModels`, decisions/0017): kept by the engine in the
// user's own order, so every window shows the same ones. A change shows at once and is saved behind it.
import { FAVORITE_MODELS_MAX, type FavoriteModel } from "@mythra/protocol";
import type { Settings } from "../settings/data.ts";
import { useQueuedSetting } from "../settings/useQueuedSetting.ts";

export interface ModelRef {
  provider: string;
  model: string;
}

export interface Favorites {
  list: readonly ModelRef[];
  has: (ref: ModelRef) => boolean;
  toggle: (ref: ModelRef) => void;
  /** Why this model can't be starred now, or undefined when it can. */
  blocked: (ref: ModelRef) => string | undefined;
  canArrange: boolean;
  /** Puts the ones shown in this order. Returns the whole list, or undefined when it can't now. */
  arrange: (shown: readonly ModelRef[]) => readonly ModelRef[] | undefined;
  error: string | undefined;
}

export const same = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.model === b.model;
const NONE: readonly ModelRef[] = [];
const read = (s: Settings | null): readonly ModelRef[] => s?.favoriteModels ?? NONE;

/**
 * The whole list with the shown ones in a new order. One that isn't shown (its provider isn't set up,
 * or isn't offered in this picker) keeps its place, so it comes back where it was.
 */
export function arranged(
  list: readonly ModelRef[],
  shown: readonly ModelRef[],
): readonly ModelRef[] {
  const next = shown.filter((s) => list.some((f) => same(f, s)));
  const moves = list.map((f) => next.some((s) => same(s, f)));
  let at = 0;
  return list.map((f, i) => (moves[i] ? (next[at++] ?? f) : f));
}

export function useFavorites(): Favorites {
  const { value, canSave, save, error } = useQueuedSetting<readonly ModelRef[]>(read, (list) => ({
    favoriteModels: list as FavoriteModel[],
  }));
  const has = (ref: ModelRef) => value.some((f) => same(f, ref));
  const blocked = (ref: ModelRef) => {
    if (!canSave) return "Favorites can't be changed right now";
    if (value.length >= FAVORITE_MODELS_MAX && !has(ref))
      return `You can star up to ${FAVORITE_MODELS_MAX} models`;
    return undefined;
  };
  return {
    list: value,
    has,
    blocked,
    toggle: (ref) => {
      if (blocked(ref)) return;
      save(has(ref) ? value.filter((f) => !same(f, ref)) : [...value, ref]);
    },
    canArrange: canSave,
    arrange: (shown) => {
      if (!canSave) return undefined;
      const next = arranged(value, shown);
      save(next);
      return next;
    },
    error,
  };
}
