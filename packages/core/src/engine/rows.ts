// Reading entities back. Every table keeps the full wire entity in `doc` (store/schema/v1-projects.ts),
// so a read is one parse; the other columns exist for constraints, indexes and recovery queries.
import { resolve } from "node:path";
import {
  type Checkout,
  type Criterion,
  DEFAULT_SUBAGENTS_AT_ONCE,
  DEFAULT_TITLE_SETTINGS,
  DEFAULT_USAGE_SHOW,
  DEFAULT_WINDOW_CLOSE,
  type Draft,
  type OnboardingState,
  type Project,
  type Request,
  type Settings,
  type Task,
  type Thread,
  type Turn,
} from "@mythra/protocol";
import type { Row, SqlParams } from "../store/messages.ts";
import type { Store } from "../store/store.ts";

export const LIVE_TURN_STATUSES = "('queued', 'starting', 'running', 'stopping', 'unresolved')";

export type DocTable =
  | "projects"
  | "checkouts"
  | "tasks"
  | "criteria"
  | "findings"
  | "check_definitions"
  | "threads"
  | "turns"
  | "items"
  | "requests"
  | "queue_entries"
  | "receipts";

export function parseDoc<T>(row: Row | undefined): T | null {
  const doc = row?.doc;
  return typeof doc === "string" ? (JSON.parse(doc) as T) : null;
}

export function parseDocs<T>(rows: readonly Row[]): T[] {
  return rows.map((r) => JSON.parse(String(r.doc)) as T);
}

export async function loadDoc<T>(store: Store, table: DocTable, id: string): Promise<T | null> {
  return parseDoc<T>(await store.get(`SELECT doc FROM ${table} WHERE id = ?`, [id]));
}

export const loadProject = (s: Store, id: string) => loadDoc<Project>(s, "projects", id);
export const loadCheckout = (s: Store, id: string) => loadDoc<Checkout>(s, "checkouts", id);
export const loadTask = (s: Store, id: string) => loadDoc<Task>(s, "tasks", id);
export const loadCriterion = (s: Store, id: string) => loadDoc<Criterion>(s, "criteria", id);
export const loadThread = (s: Store, id: string) => loadDoc<Thread>(s, "threads", id);
export const loadTurn = (s: Store, id: string) => loadDoc<Turn>(s, "turns", id);
export const loadRequest = (s: Store, id: string) => loadDoc<Request>(s, "requests", id);

export type Queries<K extends string> = Record<K, { sql: string; params?: SqlParams }>;

/** Reads named queries from one consistent store state; each result is found by its name. */
export async function readNamed<K extends string>(
  store: Store,
  queries: Queries<K>,
): Promise<{ watermark: string; rows: Record<K, Row[]> }> {
  const names = Object.keys(queries) as K[];
  const { watermark, results } = await store.read(names.map((n) => queries[n]));
  const rows = Object.fromEntries(names.map((n, i) => [n, results[i] ?? []])) as Record<K, Row[]>;
  return { watermark, rows };
}

export async function loadDraft(s: Store, threadId: string): Promise<Draft | null> {
  return parseDoc<Draft>(await s.get("SELECT doc FROM drafts WHERE thread_id = ?", [threadId]));
}

/** The thread a turn, request or queue entry belongs to (command routing). */
export async function threadOf(
  s: Store,
  table: "turns" | "requests" | "queue_entries",
  id: string,
): Promise<string | null> {
  const row = await s.get<{ thread_id: string }>(`SELECT thread_id FROM ${table} WHERE id = ?`, [
    id,
  ]);
  return row?.thread_id ?? null;
}

function defaultSettings(worktreeRoot: string): Omit<Settings, "rev"> {
  return {
    providers: {},
    engine: { keepRunningInBackground: false, idleExitMinutes: 10 },
    editor: {},
    terminal: {},
    voice: {},
    relay: { hintDismissed: false },
    worktrees: { root: worktreeRoot },
    remote: { hosts: [], origins: [] },
    notifications: { enabled: true },
    titles: DEFAULT_TITLE_SETTINGS,
    window: { onClose: DEFAULT_WINDOW_CLOSE },
    subagentGuidance: "",
    subagentsAtOnce: DEFAULT_SUBAGENTS_AT_ONCE,
    usage: { show: DEFAULT_USAGE_SHOW },
  };
}

/**
 * The `meta` key of a data folder made by an engine that has the first-run setup. Its value says
 * whether the user had 1.x (`FirstRun`).
 */
export const FIRST_RUN = "firstRun";
export type FirstRun = { returning: boolean };

/**
 * The first-run setup nobody has moved in yet: everyone gets it once, on the first start of an
 * engine that has it. A data folder without the key is older than the setup, so its user is back.
 */
async function newOnboarding(s: Store): Promise<OnboardingState> {
  const made = parseDoc<FirstRun>(
    await s.get("SELECT value AS doc FROM meta WHERE key = ?", [FIRST_RUN]),
  );
  return { state: "active", step: "welcome", returning: made ? made.returning === true : true };
}

/**
 * Where new worktrees go when settings don't name a folder (`root`), and the folder that was the
 * default before CODEX-056 (`legacy`: the data folder's own `worktrees`).
 */
export interface WorktreeRoots {
  root: string;
  legacy: string;
}

export async function loadSettings(
  s: Store,
  roots: WorktreeRoots,
): Promise<{ settings: Settings; stored: boolean }> {
  const row = parseDoc<Settings>(await s.get("SELECT doc FROM settings WHERE id = 1"));
  if (!row) {
    const onboarding = await newOnboarding(s);
    return { settings: { rev: 0, ...defaultSettings(roots.root), onboarding }, stored: false };
  }
  // 2.0.0's switch for the usage counts (decisions/0024): gone, so an older window doesn't show it off.
  delete (row as { usageCounts?: unknown }).usageCounts;
  // Settings saved before there was a first-run setup: it starts now, and the next save keeps it.
  row.onboarding ??= await newOnboarding(s);
  // Saving any setting stored the old default too. It follows the new default, so new worktrees
  // leave the user-only data folder; the next save stores the new folder.
  // quirk: CODEX-056
  if (resolve(row.worktrees.root) === resolve(roots.legacy)) {
    row.worktrees = { ...row.worktrees, root: roots.root };
  }
  return { settings: row, stored: true };
}
