// What the user allowed "for this session", in the adapter's own terms. The engine keeps the list
// with the thread's provider session and hands it back when it resumes that session in a new process
// (lifecycle.md §2.3); a new session starts without one. A provider that can't be told what was
// allowed is given the same answer again when it asks the same thing.
import { createHash } from "node:crypto";

/** One thing allowed, as a key that says nothing by itself: a command can be long, or private. */
export function grantKey(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

export class SessionGrants {
  /** Everything allowed so far, the restored ones included. */
  readonly #all: Set<string>;
  /** What this process of the provider was told, and so remembers by itself. */
  readonly #told = new Set<string>();

  constructor(restored: readonly string[] = []) {
    this.#all = new Set(restored);
  }

  get list(): readonly string[] {
    return [...this.#all];
  }

  /** The user allowed these for the session, and the provider was told. */
  allow(keys: readonly string[]): void {
    for (const key of keys) {
      this.#all.add(key);
      this.#told.add(key);
    }
  }

  /**
   * Whether a request for `keys` gets the answer the user gave before. Only if every one of them was
   * allowed, and this process doesn't know it yet: one that knows and still asks has a reason, so
   * that goes to the user. A provider that never remembers (`forgets`) is always answered.
   */
  covers(keys: readonly string[] | undefined, forgets = false): boolean {
    if (!keys?.length || !keys.every((k) => this.#all.has(k))) return false;
    return forgets || keys.some((k) => !this.#told.has(k));
  }
}
