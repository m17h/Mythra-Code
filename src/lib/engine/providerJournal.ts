/**
 * Reader for the native provider-event journal (`src-tauri/src/provider_journal.rs`).
 *
 * Rust keeps a bounded per-thread ring of the exact Claude and Cursor event
 * envelopes it emits, and stamps each emitted envelope with
 * `journalEpoch` / `journalSeq` (`ProviderJournalPosition`). This module reads
 * that ring back, so a later slice can replay output a reloaded page missed.
 * Nothing calls it yet.
 *
 * Both readers resolve to `null` when the journal is unavailable: the native
 * commands are missing (an older backend, so this file can merge in any order
 * with the intake slice), the window may not invoke them, or the thread has no
 * ring. Callers treat `null` like an epoch mismatch and fall back to the
 * terminal-receipt recovery that exists today.
 *
 * No React, Zustand or DOM imports. `invoke` is a parameter, defaulting to
 * Tauri's, so the same code can run behind another engine host.
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { ClaudeEvent } from "../claude";
import type { CursorEvent } from "../cursor";
import type { ProviderJournalPosition } from "./protocol";

export type ProviderJournalInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/** Which router an entry belongs to: `routeClaudeEvent` or `routeCursorEvent`. */
export type ProviderJournalEventName = "claude-event" | "cursor-event";

export type ProviderJournalEntry =
  | { seq: number; event: "claude-event"; payload: ClaudeEvent & ProviderJournalPosition }
  | { seq: number; event: "cursor-event"; payload: CursorEvent & ProviderJournalPosition };

export interface ProviderJournalPage {
  epoch: string;
  /** Oldest retained sequence; `lastSeq + 1` when nothing is retained. */
  firstSeq: number;
  lastSeq: number;
  /** Entries strictly after the requested position, in order, at most `limit`. */
  entries: ProviderJournalEntry[];
  /**
   * True exactly when `entries` do not continue directly from the requested
   * position: entries in between were evicted, `after` names another epoch,
   * or `after` is ahead of the ring. Replay is then incomplete.
   */
  truncated: boolean;
}

export interface ProviderJournalBounds {
  epoch: string;
  firstSeq: number;
  lastSeq: number;
  /** The last recorded message was terminal (result, exit, error, cutoff). */
  settled: boolean;
}

export interface ProviderJournalReadOptions {
  /** Read strictly after this position. Omit to read from the oldest retained entry. */
  after?: { epoch: string; seq: number };
  /** Default 512, at most 4,096 (the per-thread entry bound). */
  limit?: number;
}

interface RawJournalPage {
  epoch: string;
  firstSeq: number;
  lastSeq: number;
  entries: { seq: number; event: ProviderJournalEventName; payload: string }[];
  truncated: boolean;
}

function journalUnavailable(reason: unknown): boolean {
  const message = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : "";
  return /not found|unknown command|cannot use the requested action|state not managed/i.test(message)
    // No Tauri IPC in this realm (browser preview, tests).
    || (reason instanceof TypeError && /__TAURI|invoke|undefined/i.test(reason.message));
}

async function call<T>(invoke: ProviderJournalInvoke, command: string, args: Record<string, unknown>): Promise<T | null> {
  try {
    return await invoke<T | null>(command, args);
  } catch (reason) {
    if (journalUnavailable(reason)) return null;
    throw reason;
  }
}

export async function readProviderJournal(
  threadId: string,
  options: ProviderJournalReadOptions = {},
  invoke: ProviderJournalInvoke = tauriInvoke,
): Promise<ProviderJournalPage | null> {
  const raw = await call<RawJournalPage>(invoke, "provider_journal_read", {
    threadId,
    after: options.after ?? null,
    limit: options.limit ?? null,
  });
  if (!raw) return null;
  return {
    epoch: raw.epoch,
    firstSeq: raw.firstSeq,
    lastSeq: raw.lastSeq,
    truncated: raw.truncated,
    // Each payload is the exact JSON text Rust emitted for that envelope.
    entries: raw.entries.map((entry) => ({ seq: entry.seq, event: entry.event, payload: JSON.parse(entry.payload) }) as ProviderJournalEntry),
  };
}

export async function providerJournalPosition(
  threadId: string,
  invoke: ProviderJournalInvoke = tauriInvoke,
): Promise<ProviderJournalBounds | null> {
  return call<ProviderJournalBounds>(invoke, "provider_journal_position", { threadId });
}

/** The journal stamp on an emitted envelope, or `null` for an unstamped one. */
export function journalPositionOf(envelope: unknown): ProviderJournalPosition | null {
  if (!envelope || typeof envelope !== "object") return null;
  const { journalEpoch, journalSeq } = envelope as Partial<ProviderJournalPosition>;
  return typeof journalEpoch === "string" && typeof journalSeq === "number" && Number.isSafeInteger(journalSeq) && journalSeq > 0
    ? { journalEpoch, journalSeq }
    : null;
}
