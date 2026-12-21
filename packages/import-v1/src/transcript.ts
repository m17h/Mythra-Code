// One 1.x transcript (Claude or Cursor), read the way 1.x read it (`persistence.rs`
// read_local_transcript_page): the whole-value `kiwi.<provider>Thread.<id>` row is the source of
// truth while it's newer than the chunked copy; with no such row the transcript was deleted, and
// chunks left behind are never brought back. Entries come out in 1.x's timeline order.
import type { DatabaseSync } from "node:sqlite";
import type { V1Entry, V1EntryStatus, V1Transcript, V1TranscriptProvider } from "./model.ts";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

const legacyKey = (provider: V1TranscriptProvider, id: string) => `kiwi.${provider}Thread.${id}`;

interface Raw {
  kind: "message" | "activity";
  entry: unknown;
}

function legacyRow(db: DatabaseSync, provider: V1TranscriptProvider, id: string) {
  return db
    .prepare("SELECT value, updated_at AS updatedAt FROM app_state WHERE key = ?")
    .get(legacyKey(provider, id)) as { value: string; updatedAt: number } | undefined;
}

function metaRow(db: DatabaseSync, provider: V1TranscriptProvider, id: string) {
  return db
    .prepare(
      "SELECT head_seq AS headSeq, legacy_updated_at AS legacyAt FROM local_transcript_meta WHERE provider = ? AND thread_id = ?",
    )
    .get(provider, id) as { headSeq: number; legacyAt: number } | undefined;
}

/** 1.x still had a transcript for this thread (its whole-value row is the marker). */
export function hasTranscript(db: DatabaseSync, provider: V1TranscriptProvider, id: string) {
  return legacyRow(db, provider, id) !== undefined;
}

/** The whole-value row: messages then activities, as 1.x stored them; null when unusable. */
function fromLegacy(value: string, id: string): Raw[] | null {
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isObj(v) || !isObj(v.thread) || v.thread.id !== id) return null;
  const list = (x: unknown) => (Array.isArray(x) ? x : []);
  return [
    ...list(v.messages).map((entry) => ({ kind: "message" as const, entry })),
    ...list(v.activities).map((entry) => ({ kind: "activity" as const, entry })),
  ];
}

function fromChunks(db: DatabaseSync, provider: string, id: string, headSeq: number): Raw[] {
  const rows = db
    .prepare(
      "SELECT entries_json AS json FROM local_transcript_chunks WHERE provider = ? AND thread_id = ? AND seq <= ? ORDER BY seq",
    )
    .all(provider, id, headSeq) as { json: string }[];
  const out: Raw[] = [];
  for (const row of rows) {
    const entries: unknown = JSON.parse(row.json);
    if (!Array.isArray(entries)) throw new Error("a transcript chunk isn't a list");
    for (const w of entries) {
      if (isObj(w) && (w.kind === "message" || w.kind === "activity")) {
        out.push({ kind: w.kind, entry: w.entry });
      }
    }
  }
  return out;
}

/** 1.x's timeline order: by `timelineOrder`, entries without one last, ties in stored order. */
function ordered(raw: Raw[]): Raw[] {
  const order = (r: Raw) => {
    const o = isObj(r.entry) ? r.entry.timelineOrder : undefined;
    return typeof o === "number" && Number.isFinite(o) ? o : Number.POSITIVE_INFINITY;
  };
  return raw
    .map((r, i) => ({ r, i, o: order(r) }))
    .sort((a, b) => a.o - b.o || a.i - b.i)
    .map((x) => x.r);
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

function statusOf(raw: unknown): V1EntryStatus {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  if (/fail|error|declin|denied|reject/.test(s)) return "failed";
  if (/cancel|interrupt|stop|abort/.test(s)) return "cancelled";
  return "done";
}

const TOOLS = { command: "command", file: "edit", agent: "other" } as const;

/** One stored entry in 2.0's terms; null for a shape this reader doesn't know. */
export function toEntry(r: Raw, at: number): V1Entry | null {
  if (!isObj(r.entry)) return null;
  const entry = entryOf(r.kind, r.entry, at);
  const ms = r.entry.turnDurationMs;
  return entry && typeof ms === "number" && Number.isFinite(ms) && ms >= 0
    ? { ...entry, turnMs: ms }
    : entry;
}

function entryOf(kind: Raw["kind"], e: Json, at: number): V1Entry | null {
  const key = typeof e.id === "string" && e.id ? e.id : `#${at}`;
  if (kind === "message") {
    if (e.role === "user") {
      const images = Array.isArray(e.attachments) ? e.attachments.length : 0;
      return { kind: "user", key, text: text(e.text), images };
    }
    return e.role === "assistant" ? { kind: "assistant", key, text: text(e.text) } : null;
  }
  const activity = e.kind;
  if (activity === "reasoning") {
    return { kind: "reasoning", key, text: text(e.detail) || text(e.title) };
  }
  if (activity === "command" || activity === "file" || activity === "agent") {
    return {
      kind: "tool",
      key,
      tool: TOOLS[activity],
      title: text(e.title) || activity,
      detail: text(e.detail) || null,
      status: statusOf(e.status),
    };
  }
  if (activity === "warning" || activity === "compaction") {
    const words = [text(e.title), text(e.detail)].filter(Boolean).join(": ");
    return { kind: "note", key, text: words || "The agent summarized its earlier conversation." };
  }
  return null;
}

/**
 * The transcript of one Claude or Cursor thread, or null when 1.x no longer had one. Throws when
 * its stored form can't be read.
 */
export function readTranscript(
  db: DatabaseSync,
  provider: V1TranscriptProvider,
  id: string,
): V1Transcript | null {
  const legacy = legacyRow(db, provider, id);
  if (!legacy) return null;
  const meta = metaRow(db, provider, id);
  let raw: Raw[] | null = null;
  if (!meta || legacy.updatedAt > meta.legacyAt) raw = fromLegacy(legacy.value, id);
  // A damaged newer whole-value row never hides the last complete chunked copy (as in 1.x).
  if (!raw && meta) raw = fromChunks(db, provider, id, meta.headSeq);
  if (!raw) throw new Error("the transcript's stored form can't be read");
  const entries: V1Entry[] = [];
  let dropped = 0;
  for (const [i, r] of ordered(raw).entries()) {
    const entry = toEntry(r, i);
    if (entry) entries.push(entry);
    else dropped++;
  }
  return { entries, dropped };
}
