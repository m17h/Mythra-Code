// The index of a copy of 1.x's database: its projects, its threads and chats (where each belongs),
// what is skipped and why, and what never comes over. It follows 1.x's own reading rules
// (`src/lib/threadList.ts`, `src-tauri/src/persistence.rs`); transcripts are read one at a time
// (transcript.ts).
import type { DatabaseSync } from "node:sqlite";
import type {
  V1Index,
  V1LeftBehind,
  V1LeftBehindKind,
  V1Project,
  V1Provider,
  V1Skip,
  V1Thread,
  V1TranscriptProvider,
} from "./model.ts";
import { folderKey, v1ChatsPath } from "./paths.ts";
import { hasTranscript } from "./transcript.ts";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

function parse(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** One `app_state` value, parsed; undefined when absent or not JSON. */
export function stateValue(db: DatabaseSync, key: string): unknown {
  const row = db.prepare("SELECT value FROM app_state WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return parse(row?.value);
}

const recordOf = (v: unknown): Json => (isObj(v) ? v : {});

function idSet(v: unknown): Set<string> {
  if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === "string"));
  return new Set(Object.keys(recordOf(v)).filter((k) => recordOf(v)[k]));
}

function providerOf(raw: unknown): V1Provider | null {
  const p = typeof raw === "string" ? raw.toLowerCase() : "";
  if (p.startsWith("lmstudio")) return "lmstudio";
  return p === "openai" || p === "openrouter" || p === "claude" || p === "cursor" ? p : null;
}

/**
 * 1.x's times are Unix seconds (a thread record's `updatedAt`, from Codex) or milliseconds
 * (`archivedAt`). Below 1e11 is seconds: as ms that would be before 1974.
 */
const isoOf = (t: unknown): string | null => {
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) return null;
  return new Date(t < 1e11 ? t * 1000 : t).toISOString();
};

const LEFT_BEHIND: readonly [V1LeftBehindKind, string][] = [
  ["schedules", "kiwi.scheduledTasks"],
  ["workflows", "kiwi.workflows"],
  ["checkpoints", "kiwi.checkpoints"],
  ["worktrees", "kiwi.threadWorktrees"],
  ["runCommands", "kiwi.projectActions"],
  ["customAgents", "kiwi.customAgents"],
  ["queuedMessages", "kiwi.queuedTurns"],
  ["drafts", "kiwi.drafts"],
];

function leftBehind(db: DatabaseSync): V1LeftBehind[] {
  return LEFT_BEHIND.flatMap(([what, key]) => {
    const v = stateValue(db, key);
    const count = Array.isArray(v) ? v.length : isObj(v) ? Object.keys(v).length : 0;
    return count > 0 ? [{ what, count }] : [];
  });
}

/** A thread as 1.x listed it: its sidebar record, an archived record, or a transcript's own. */
interface Candidate {
  key: string;
  record: Json;
  archived: boolean;
  /** The folder 1.x bound it to. */
  folder: string | null;
}

interface Places {
  caseless: boolean;
  projects: Map<string, V1Project>;
  /** Folder key → project key; a 1.x worktree project's folder → its source project. */
  byFolder: Map<string, string>;
  /** Folder keys of 1.x's chats. */
  chats: Set<string>;
}

function readProjects(db: DatabaseSync, dir: string, caseless: boolean, skipped: V1Skip[]) {
  const places: Places = {
    caseless,
    projects: new Map(),
    byFolder: new Map(),
    chats: new Set([folderKey(v1ChatsPath(dir), caseless)]),
  };
  const raw = stateValue(db, "kiwi.projects");
  const list = Array.isArray(raw) ? raw : [];
  const worktrees: { folder: string; source: string }[] = [];
  for (const [i, p] of list.entries()) {
    const key = isObj(p) ? str(p.id) : null;
    const path = isObj(p) ? str(p.path) : null;
    if (!isObj(p) || !key || !path) {
      skipped.push({ kind: "project", key: key ?? `#${i}`, reason: "unreadable" });
      continue;
    }
    const folder = folderKey(path, caseless);
    if (p.isChat === true) {
      places.chats.add(folder);
      continue;
    }
    const source = isObj(p.worktree) ? str(p.worktree.source) : null;
    if (source) {
      worktrees.push({ folder, source });
      continue;
    }
    if (places.byFolder.has(folder)) continue;
    places.byFolder.set(folder, key);
    places.projects.set(key, { key, name: str(p.name) ?? path, path, pinned: p.pinned === true });
  }
  // A 1.x worktree project's threads belong to the project it was made from.
  for (const w of worktrees) {
    const target =
      places.projects.get(w.source)?.key ?? places.byFolder.get(folderKey(w.source, caseless));
    if (target && !places.byFolder.has(w.folder)) places.byFolder.set(w.folder, target);
  }
  return places;
}

function candidates(db: DatabaseSync): Candidate[] {
  const out = new Map<string, Candidate>();
  const bound = recordOf(stateValue(db, "kiwi.threadProjects"));
  const folderOf = (key: string, fallback: unknown) => str(bound[key]) ?? str(fallback);
  for (const [key, record] of Object.entries(recordOf(stateValue(db, "kiwi.knownThreads")))) {
    if (!isObj(record)) continue;
    out.set(key, { key, record, archived: false, folder: folderOf(key, record.cwd) });
  }
  // Archived threads left 1.x's sidebar index; archived wins over a stale live record.
  const archived = stateValue(db, "kiwi.archivedThreads");
  for (const a of Array.isArray(archived) ? archived : Object.values(recordOf(archived))) {
    const key = isObj(a) ? str(a.id) : null;
    if (!isObj(a) || !key) continue;
    const live = out.get(key)?.record;
    const record: Json = {
      ...live,
      id: key,
      name: str(a.label) ?? live?.name ?? null,
      modelProvider: a.provider ?? live?.modelProvider,
      updatedAt: a.archivedAt ?? live?.updatedAt,
    };
    out.set(key, { key, record, archived: true, folder: folderOf(key, a.path ?? live?.cwd) });
  }
  // Claude and Cursor transcripts whose thread 1.x no longer listed (its orphan discovery).
  const metas = db
    .prepare("SELECT provider, thread_id AS id, thread_json AS json FROM local_transcript_meta")
    .all() as { provider: string; id: string; json: string }[];
  const legacy = db
    .prepare(
      "SELECT key, value FROM app_state WHERE key LIKE 'kiwi.claudeThread.%' OR key LIKE 'kiwi.cursorThread.%'",
    )
    .all() as { key: string; value: string }[];
  const orphans = [
    ...metas.map((m) => ({ provider: m.provider, id: m.id, thread: parse(m.json) })),
    ...legacy.map((l) => {
      const provider = l.key.startsWith("kiwi.claudeThread.") ? "claude" : "cursor";
      const id = l.key.slice(`kiwi.${provider}Thread.`.length);
      const v = parse(l.value);
      return { provider, id, thread: isObj(v) ? v.thread : undefined };
    }),
  ];
  for (const o of orphans) {
    if (out.has(o.id) || !isObj(o.thread) || o.thread.id !== o.id) continue;
    const record: Json = { ...o.thread, modelProvider: o.thread.modelProvider ?? o.provider };
    out.set(o.id, { key: o.id, record, archived: false, folder: folderOf(o.id, record.cwd) });
  }
  return [...out.values()];
}

function isSubagent(c: Candidate, children: Json): boolean {
  const parent = str(c.record.parentThreadId);
  return (
    (!!parent && parent !== c.key) || c.record.threadSource === "subagent" || c.key in children
  );
}

export interface ReadIndexOptions {
  /** 1.x's data folder (its chats ran in `normal-chats` there). */
  dir: string;
  /** Compare folders without case (Windows, macOS). */
  caseless: boolean;
}

/** Reads the index from an open copy of 1.x's database. */
export function readIndex(db: DatabaseSync, o: ReadIndexOptions): V1Index {
  const skipped: V1Skip[] = [];
  const places = readProjects(db, o.dir, o.caseless, skipped);
  const children = recordOf(stateValue(db, "kiwi.childAgentLinks"));
  const worktreeRecords = recordOf(stateValue(db, "kiwi.threadWorktrees"));
  const models = recordOf(stateValue(db, "kiwi.threadModels"));
  const pinned = idSet(stateValue(db, "kiwi.pinnedThreads"));
  const threads: V1Thread[] = [];
  for (const c of candidates(db)) {
    if (isSubagent(c, children)) {
      skipped.push({ kind: "thread", key: c.key, reason: "subagent" });
      continue;
    }
    const wt = recordOf(worktreeRecords[c.key]);
    const folder = c.folder ? folderKey(c.folder, places.caseless) : null;
    const wtProject = str(wt.projectPath) ?? str(wt.projectId);
    const viaWorktree = wtProject
      ? (places.projects.get(wtProject)?.key ??
        places.byFolder.get(folderKey(wtProject, places.caseless)))
      : undefined;
    const projectKey = viaWorktree ?? (folder ? places.byFolder.get(folder) : undefined);
    const chat = !projectKey && !!folder && places.chats.has(folder);
    if (!projectKey && !chat) {
      skipped.push({ kind: "thread", key: c.key, reason: "noProject" });
      continue;
    }
    const project = projectKey ? places.projects.get(projectKey) : undefined;
    const provider = providerOf(c.record.modelProvider);
    const transcript: V1TranscriptProvider | null =
      (provider === "claude" || provider === "cursor") && hasTranscript(db, provider, c.key)
        ? provider
        : null;
    threads.push({
      key: c.key,
      projectKey: projectKey ?? null,
      title: str(c.record.name),
      preview: typeof c.record.preview === "string" ? c.record.preview : "",
      provider,
      model: str(models[c.key]),
      archived: c.archived,
      pinned: pinned.has(c.key),
      updatedAt: isoOf(c.record.updatedAt),
      inProjectFolder:
        !!project && !viaWorktree && folder === folderKey(project.path, places.caseless),
      transcript,
    });
  }
  return { projects: [...places.projects.values()], threads, skipped, leftBehind: leftBehind(db) };
}
