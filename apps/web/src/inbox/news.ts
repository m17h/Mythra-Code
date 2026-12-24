// What is new on the Inbox since the window was last open (product.md §2.8). It holds what the engine
// says waits on the user against what waited then, and never compares times: a clock that is off can't
// make something new, and what was answered elsewhere meanwhile isn't.
import { type DeskEntry, inboxSections } from "./model.ts";

/** What waited while the window was last open. */
const KEY = "mythra.inbox.seen.v2";

/**
 * Everything that waits on the user, a line each. A run's work can end twice (another of its checks
 * failed), which is one piece of news, so its line has no time.
 */
export function waiting(entries: readonly DeskEntry[]): string[] {
  const { needs, finished } = inboxSections(entries);
  return [
    ...needs.map((e) => `${e.id} ${e.since}`),
    ...finished.map((e) => `${e.id} ${e.outcome}`),
  ];
}

/** Without a record of what waited before, nothing counts as new. */
export function isNews(now: readonly string[], before: readonly string[] | null): boolean {
  return before !== null && now.some((line) => !before.includes(line));
}

export function readBefore(): string[] | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return Array.isArray(kept) ? kept : null;
  } catch {
    return null;
  }
}

export function keepNow(now: readonly string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(now));
  } catch {
    // Storage blocked: the app opens where it was.
  }
}
