// Whether the page on screen is where the window stays (opening.ts decides): not while a new window, or
// one back from the tray, may still go to the Inbox.
import { newValue, useValue } from "../data/value.ts";

export const starting = newValue(false);
/** The window was in the tray, and hasn't settled where it goes from there. */
export const returning = newValue(false);

/**
 * A new window doesn't know yet whether it stays here. A thread keeps showing its shape until then, so
 * a conversation never appears and is taken away again.
 */
export const useStarting = () => useValue(starting);

/** The window stays on this page, so what it shows counts as seen. */
export function useSettled(): boolean {
  const back = useValue(returning);
  return !useStarting() && !back;
}
