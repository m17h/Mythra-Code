// Small engine utilities: ULID ids, the real clock, and the serialized mailbox every actor runs on.
import { randomBytes } from "node:crypto";
import { type IdKind, type IdOf, makeId } from "@mythra/protocol";
import type { ClockPort, IdPort } from "./ports.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 48 bits of milliseconds, then 80 random bits, in Crockford base32 (26 characters). */
export function ulid(now = Date.now()): string {
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  const bytes = randomBytes(16);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD.charAt((bytes[i] ?? 0) % 32);
  return time + rand;
}

export function ulidIds(clock: ClockPort = realClock): IdPort {
  return { next: <K extends IdKind>(kind: K): IdOf<K> => makeId(kind, ulid(clock.now())) };
}

export const realClock: ClockPort = {
  now: () => Date.now(),
  setTimer(ms, fn) {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  },
};

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Thrown into callers once the engine halted: nothing more is written. */
export class Halted extends Error {
  override readonly name = "Halted";
}

/**
 * One serialized lane: tasks run one at a time, in the order they were posted. A failing task
 * doesn't stop the lane. Tasks must not wait on provider I/O; they read, decide and commit.
 */
export class Mailbox {
  #tail: Promise<unknown> = Promise.resolve();
  #halted = false;

  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#halted) return Promise.reject(new Halted("engine halted"));
    const result = this.#tail.then(() => {
      if (this.#halted) throw new Halted("engine halted");
      return task();
    });
    this.#tail = result.catch(() => {});
    return result;
  }

  halt(): void {
    this.#halted = true;
  }

  /** Resolves when everything posted so far has run. */
  idle(): Promise<void> {
    return this.#tail.then(() => {});
  }
}

/** Mailboxes created on demand by key. */
export class Lanes {
  readonly #lanes = new Map<string, Mailbox>();
  #halted = false;

  lane(key: string): Mailbox {
    let m = this.#lanes.get(key);
    if (!m) {
      m = new Mailbox();
      if (this.#halted) m.halt();
      this.#lanes.set(key, m);
    }
    return m;
  }

  halt(): void {
    this.#halted = true;
    for (const m of this.#lanes.values()) m.halt();
  }
}

/** Deep-ish structural equality for JSON entities. */
export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `T` with members that may be `undefined` made optional instead (exactOptionalPropertyTypes). */
export type Clean<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** Removes `undefined` members, so a `{ ...x, field: undefined }` round-trips like the stored JSON. */
export function clean<T extends object>(o: T): Clean<T> {
  return JSON.parse(JSON.stringify(o)) as Clean<T>;
}

/** `{ ...a, ...b }` where `b`'s undefined members don't overwrite `a`'s (settings patches). */
export function patch<T extends object>(
  a: T,
  b: { [K in keyof T]?: T[K] | undefined } | undefined,
): T {
  return { ...a, ...(b ? clean(b) : {}) } as T;
}
