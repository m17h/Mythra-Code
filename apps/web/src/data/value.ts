import { useSyncExternalStore } from "react";

/**
 * One value for the whole window, outside React: a dialog that's open, a request waiting for the row
 * it names. Any code can set it, and what shows it draws again. Never remembered.
 */
export interface Value<T> {
  get(): T;
  set(next: T): void;
  /** Returns the way to stop. */
  subscribe(listener: () => void): () => void;
}

export function newValue<T>(initial: T): Value<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of listeners) l();
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

export const useValue = <T>(value: Value<T>): T => useSyncExternalStore(value.subscribe, value.get);
