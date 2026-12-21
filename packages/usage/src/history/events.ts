// What the usage history keeps for one request a provider logged on this computer (decisions/0012):
// counts, model, time, folder and session. Never any message content.
//
// Worker-loadable: Node built-ins and relative imports only (history/worker.ts runs this file).
import { createHash } from "node:crypto";

/** Which provider program wrote a log, and so how to read it. */
export type LogFamily = "claude-code" | "codex";

export interface UsageEvent {
  /**
   * The de-duplication key: a 53-bit hash of what identifies the request (Claude's message and
   * request ids, Codex's response id). Every copy of one request has the same id, wherever it was
   * logged, so the store keeps one row per request.
   */
  readonly id: number;
  /** Epoch ms. */
  readonly at: number;
  /** protocol `ProviderId`: who served the request (`codex` or `openrouter` for a Codex log). */
  readonly provider: string;
  readonly model: string;
  /** The working folder the session ran in, as logged. */
  readonly folder: string | null;
  /** The provider's own session or thread id, so Mythra's own sessions can be told apart. */
  readonly session: string | null;
  /** Uncached input. */
  readonly input: number;
  /** Output, reasoning included. */
  readonly output: number;
  readonly cacheRead: number;
  /** Short-lived cache writes (Claude's 5 minutes, OpenAI's default). */
  readonly cacheWrite: number;
  /** Claude's 1-hour cache writes. */
  readonly cacheWriteLong: number;
  /** The part of `output` that was reasoning, where the provider says. */
  readonly reasoning: number;
}

/** Who a log says paid for a session's requests: the sign-in's plan, or an API key. */
export type LoggedBilling = "subscription" | "apiKey";

/** What a log says about a session besides its requests (M3.37). */
export interface SessionFacts {
  /**
   * A sub-agent's: the session at the top that started it. Its requests belong to that session's
   * turn, and are billed as it was.
   */
  readonly root?: string;
  /** Who paid, where the log names the credential. */
  readonly billing?: LoggedBilling;
}

/** Where a parser reports what a log says about a session; the scan stores it with the requests. */
export type FactSink = (session: string, facts: SessionFacts) => void;

/** A parser's verdict on one line: an event, nothing to count, or a line that isn't JSON. */
export type LineResult = UsageEvent | null | "malformed";

/** A 53-bit integer key (it fits a JS number and SQLite's INTEGER PRIMARY KEY). */
export function keyId(source: string): number {
  const h = createHash("sha1").update(source).digest();
  // 21 bits from the first word and 32 from the second: below 2^53, never negative.
  return (h.readUInt32BE(0) & 0x1fffff) * 0x100000000 + h.readUInt32BE(4);
}

/** A non-negative whole count, or 0. */
export function count(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

export function text(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Merges two copies of one request: the larger of each count, the earliest time. */
export function mergeCopies(a: UsageEvent, b: UsageEvent): UsageEvent {
  return {
    ...a,
    at: Math.min(a.at, b.at),
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
    cacheWrite: Math.max(a.cacheWrite, b.cacheWrite),
    cacheWriteLong: Math.max(a.cacheWriteLong, b.cacheWriteLong),
    reasoning: Math.max(a.reasoning, b.reasoning),
  };
}
