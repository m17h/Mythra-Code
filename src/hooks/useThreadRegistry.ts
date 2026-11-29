import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  getThreadRegistry,
  type RegistryUpdate,
  type ThreadRegistry,
  type ThreadRegistryField,
  type ThreadRegistryState,
} from "../lib/engine/threadRegistry";

/**
 * React adapter for the thread registry (`src/lib/engine/threadRegistry.ts`).
 * Wave 1 groundwork: nothing uses it yet. Wave 2 replaces App's
 * `usePersistedState` pairs and refs with these hooks one key at a time.
 *
 * `selector` must return a value already held in the store (a field, or an
 * entry of one), not a newly built object, or React re-renders forever.
 */
export function useThreadRegistry<T>(
  selector: (state: ThreadRegistryState) => T,
  registry: ThreadRegistry = getThreadRegistry(),
): T {
  const getSnapshot = () => selector(registry.store.getState());
  return useSyncExternalStore(registry.store.subscribe, getSnapshot, getSnapshot);
}

/** Read-only view of a field's latest committed value, for callbacks that outlive a render. */
export interface ThreadRegistryRef<T> {
  readonly current: T;
}

/**
 * Same shape as `usePersistedStateRef(key, …)` for the field's storage key:
 * the value, a stable setter with that holder's write rules, and a ref that
 * always reads the latest committed value. Unlike a React ref, `current`
 * cannot be assigned; writes go through the setter or a registry action.
 */
export function useThreadRegistryFieldRef<F extends ThreadRegistryField>(
  field: F,
  registry: ThreadRegistry = getThreadRegistry(),
): [ThreadRegistryState[F], (change: RegistryUpdate<ThreadRegistryState[F]>) => void, ThreadRegistryRef<ThreadRegistryState[F]>] {
  const value = useThreadRegistry((state) => state[field], registry);
  const set = useCallback((change: RegistryUpdate<ThreadRegistryState[F]>) => registry.update(field, change), [field, registry]);
  const ref = useMemo<ThreadRegistryRef<ThreadRegistryState[F]>>(() => ({
    get current() { return registry.getState()[field]; },
  }), [field, registry]);
  return [value, set, ref];
}

/** Same shape as `usePersistedState(key, …)`. */
export function useThreadRegistryField<F extends ThreadRegistryField>(
  field: F,
  registry: ThreadRegistry = getThreadRegistry(),
): [ThreadRegistryState[F], (change: RegistryUpdate<ThreadRegistryState[F]>) => void] {
  const [value, set] = useThreadRegistryFieldRef(field, registry);
  return [value, set];
}
