// Small synthetic 1.x databases for tests and the dev UI, built on 1.x's schema
// (`src-tauri/src/persistence.rs`, state schema 1) and its `kiwi.*` keys. Never real data.
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { v1DbPath } from "./paths.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
  kind TEXT NOT NULL, thread_id TEXT, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS local_transcript_meta (provider TEXT NOT NULL, thread_id TEXT NOT NULL,
  thread_json TEXT NOT NULL, cursor_session_id TEXT, head_seq INTEGER NOT NULL, generation INTEGER NOT NULL,
  legacy_updated_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (provider, thread_id));
CREATE TABLE IF NOT EXISTS local_transcript_chunks (provider TEXT NOT NULL, thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL, entries_json TEXT NOT NULL, byte_len INTEGER NOT NULL,
  PRIMARY KEY (provider, thread_id, seq));
CREATE TABLE IF NOT EXISTS local_transcript_tail_state (provider TEXT NOT NULL, thread_id TEXT NOT NULL,
  tail_seq INTEGER NOT NULL, PRIMARY KEY (provider, thread_id));
`;

type Json = Record<string, unknown>;

export interface FixtureProject {
  id: string;
  name: string;
  path: string;
  pinned?: boolean;
  isChat?: boolean;
  worktree?: { source: string; branch: string };
}

export interface FixtureThread {
  id: string;
  /** The folder it ran in (1.x's `cwd`). */
  cwd: string;
  name?: string | null;
  /** 1.x's `modelProvider`; `claude` by default. */
  provider?: string;
  preview?: string;
  /** Milliseconds. 1.x kept a thread record's `updatedAt` in seconds and `archivedAt` in ms. */
  updatedAt?: number;
  parentThreadId?: string;
  threadSource?: string;
  /** In `kiwi.archivedThreads` instead of the sidebar index. */
  archived?: boolean;
  /** False: only its transcript is left (1.x's orphan discovery finds it). */
  listed?: boolean;
  /**
   * Its history, for Claude and Cursor: in the whole-value row (`legacy`, the default), or also in
   * chunks that are at least as new (`chunks`, which the reader then uses).
   */
  transcript?: { messages?: Json[]; activities?: Json[]; store?: "legacy" | "chunks" };
}

export interface V1Fixture {
  projects?: FixtureProject[];
  threads?: FixtureThread[];
  /** Any other `kiwi.*` key, as is (`kiwi.threadProjects`, `kiwi.scheduledTasks`, ...). */
  state?: Record<string, unknown>;
}

const T0 = Date.UTC(2026, 5, 1);

function threadRecord(t: FixtureThread): Json {
  return {
    id: t.id,
    name: t.name ?? null,
    preview: t.preview ?? "",
    cwd: t.cwd,
    updatedAt: Math.floor((t.updatedAt ?? T0) / 1000),
    modelProvider: t.provider ?? "claude",
    ...(t.parentThreadId ? { parentThreadId: t.parentThreadId } : {}),
    ...(t.threadSource ? { threadSource: t.threadSource } : {}),
  };
}

/**
 * Writes `<dir>/openkiwi.sqlite3` the way 1.x left it (WAL mode, `user_version` 1). With `open`,
 * the connection is returned still open, as a running 1.x holds it; close it when done.
 */
export function writeV1Fixture(
  dir: string,
  f: V1Fixture,
  o: { open?: boolean } = {},
): { dbPath: string; db: DatabaseSync | null } {
  mkdirSync(dir, { recursive: true });
  const dbPath = v1DbPath(dir);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA user_version = 1");
  db.exec(SCHEMA);
  const put = db.prepare(
    "INSERT OR REPLACE INTO app_state (key, value, updated_at) VALUES (?, ?, ?)",
  );
  const set = (key: string, value: unknown, at = T0) => put.run(key, JSON.stringify(value), at);
  set("kiwi.schemaVersion", 28);
  set("kiwi.projects", f.projects ?? []);
  const threads = f.threads ?? [];
  const known: Json = {};
  const archived: Json[] = [];
  for (const t of threads) {
    if (t.listed === false) continue;
    if (t.archived) {
      archived.push({
        id: t.id,
        label: t.name ?? "",
        path: t.cwd,
        archivedAt: t.updatedAt ?? T0,
        provider: t.provider ?? "claude",
      });
    } else known[t.id] = threadRecord(t);
  }
  set("kiwi.knownThreads", known);
  set("kiwi.archivedThreads", archived);
  for (const [key, value] of Object.entries(f.state ?? {})) set(key, value);
  for (const t of threads) {
    if (!t.transcript) continue;
    const provider = (t.provider ?? "claude").toLowerCase();
    const thread = threadRecord(t);
    const messages = t.transcript.messages ?? [];
    const activities = t.transcript.activities ?? [];
    set(`kiwi.${provider}Thread.${t.id}`, { thread, messages, activities });
    if (t.transcript.store !== "chunks") continue;
    const entries = [
      ...messages.map((entry) => ({ kind: "message", entry })),
      ...activities.map((entry) => ({ kind: "activity", entry })),
    ];
    const json = JSON.stringify(entries);
    db.prepare("INSERT INTO local_transcript_meta VALUES (?, ?, ?, NULL, 0, 1, ?, ?)").run(
      provider,
      t.id,
      JSON.stringify(thread),
      T0,
      T0,
    );
    db.prepare("INSERT INTO local_transcript_chunks VALUES (?, ?, 0, ?, ?)").run(
      provider,
      t.id,
      json,
      json.length,
    );
    db.prepare("INSERT INTO local_transcript_tail_state VALUES (?, ?, 1)").run(provider, t.id);
  }
  if (o.open) return { dbPath, db };
  db.close();
  return { dbPath, db: null };
}
