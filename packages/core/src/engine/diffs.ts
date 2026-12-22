// Diffs through the GitPort (protocol.md diff.summary / diff.file): a scope picks two trees, Git
// compares them, and the result is shaped for the wire.
import type {
  Checkout,
  DiffSummary,
  FileDiff,
  SnapshotId,
  Task,
  Thread,
  Turn,
} from "@mythra/protocol";
import type { Store } from "../store/store.ts";
import { isResolved } from "./binding.ts";
import { invalidState, notFound } from "./errors.ts";
import type { GitPort } from "./ports.ts";
import { loadCheckout, loadDoc, loadProject, loadThread, loadTurn } from "./rows.ts";

export type DiffScope =
  | { kind: "cumulative" }
  | { kind: "turn"; turnId: string }
  | { kind: "snapshots"; from: string; to: string }
  | { kind: "receipt"; receiptId: string };

interface Side {
  snapshotId: string;
  tree: string;
}

interface Range {
  path: string;
  from: Side;
  to: Side;
}

export async function snap(store: Store, id: string): Promise<Side> {
  const row = await store.get<{ tree: string }>("SELECT tree FROM snapshots WHERE id = ?", [id]);
  if (!row) throw notFound("snapshot", id);
  return { snapshotId: id, tree: row.tree };
}

/** The thread's checkout, or a refusal when it has none Git can compare. */
export async function gitCheckout(store: Store, thread: Thread): Promise<Checkout> {
  const c = thread.checkoutId ? await loadCheckout(store, thread.checkoutId) : null;
  if (!c || c.kind === "conversationOnly" || !isResolved(c)) {
    throw invalidState("noCheckout", "this thread has no Git checkout to diff");
  }
  return c;
}

/** Where a thread's snapshots can be read: a removed worktree's are still in the project's repository. */
export async function snapshotFolder(store: Store, thread: Thread, c: Checkout): Promise<string> {
  const project = c.removedAt ? await loadProject(store, thread.projectId) : null;
  return project?.path ?? c.path;
}

async function resolveRange(
  store: Store,
  git: GitPort,
  threadId: string,
  scope: DiffScope,
): Promise<Range> {
  const thread = await loadThread(store, threadId);
  if (!thread) throw notFound("thread", threadId);
  const c = await gitCheckout(store, thread);
  const live = async (): Promise<Side> => ({
    snapshotId: "live",
    tree: await git.liveTree(c.path),
  });
  switch (scope.kind) {
    case "cumulative": {
      const from = await baseOf(store, thread);
      return { path: c.path, from: await snap(store, from), to: await live() };
    }
    case "turn": {
      const t = await loadTurn(store, scope.turnId);
      if (!t || t.threadId !== threadId) throw notFound("turn", scope.turnId);
      if (!t.startSnapshotId) throw invalidState(t.status, "the turn has no start snapshot");
      const to = t.endSnapshotId ? await snap(store, t.endSnapshotId) : await live();
      return { path: c.path, from: await snap(store, t.startSnapshotId), to };
    }
    case "snapshots":
      return {
        path: await snapshotFolder(store, thread, c),
        from: await snap(store, scope.from),
        to: await snap(store, scope.to),
      };
    case "receipt":
      throw invalidState("receipt", "receipt diffs come with receipts");
  }
}

/** Where the task's work started: its base snapshot, else the thread's first turn start. */
async function baseOf(store: Store, thread: Thread): Promise<SnapshotId> {
  const task = await loadDoc<Task>(store, "tasks", thread.taskId);
  if (task?.baseSnapshotId) return task.baseSnapshotId;
  const first = await store.get<{ doc: string }>(
    `SELECT doc FROM turns WHERE thread_id = ? AND json_extract(doc, '$.startSnapshotId') IS NOT NULL
       ORDER BY seq LIMIT 1`,
    [thread.id],
  );
  const id = first ? (JSON.parse(first.doc) as Turn).startSnapshotId : undefined;
  if (!id) throw invalidState("noSnapshot", "nothing has run in this checkout yet");
  return id;
}

const STATUS = { added: "added", modified: "modified", deleted: "deleted", renamed: "renamed" };

export async function diffSummary(
  store: Store,
  git: GitPort,
  threadId: string,
  scope: DiffScope,
): Promise<DiffSummary> {
  const r = await resolveRange(store, git, threadId, scope);
  const d = await git.diff(r.path, r.from.tree, r.to.tree);
  return {
    from: r.from,
    to: r.to,
    files: d.files.map((f) => ({
      path: f.path,
      status: STATUS[f.status as keyof typeof STATUS] ?? "modified",
      ...(f.oldPath ? { from: f.oldPath } : {}),
      insertions: f.additions ?? 0,
      deletions: f.deletions ?? 0,
      binary: f.binary,
    })),
    stats: {
      files: d.totalFiles,
      insertions: d.additions,
      deletions: d.deletions,
      binary: d.binaryFiles,
    },
  } as DiffSummary;
}

export async function diffFile(
  store: Store,
  git: GitPort,
  a: { threadId: string; scope: DiffScope; path: string; from?: string; contextLines?: number },
): Promise<FileDiff> {
  const r = await resolveRange(store, git, a.threadId, a.scope);
  const context = a.contextLines ?? 3;
  const p = await git.filePatch(r.path, r.from.tree, r.to.tree, a.path, context, a.from);
  return { path: a.path, binary: p.binary, truncated: p.truncated, ...parsePatch(p.patch) };
}

type Hunk = FileDiff["hunks"][number];

/**
 * A unified diff's hunks and modes. Lines outside hunks (headers) are skipped, those of a second
 * file too: a rename Git doesn't recognise comes as a deletion and an addition.
 */
export function parsePatch(patch: string): Pick<FileDiff, "hunks" | "oldMode" | "newMode"> {
  const hunks: Hunk[] = [];
  const modes: { oldMode?: string; newMode?: string } = {};
  let cur: Hunk | null = null;
  for (const line of patch.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      cur = {
        oldStart: Number(h[1]),
        oldLines: h[2] === undefined ? 1 : Number(h[2]),
        newStart: Number(h[3]),
        newLines: h[4] === undefined ? 1 : Number(h[4]),
        lines: [],
      };
      hunks.push(cur);
      continue;
    }
    if (line.startsWith("diff --git ")) {
      cur = null;
      continue;
    }
    const mode = /^(old|new) mode (\d+)$/.exec(line) ?? /^(new) file mode (\d+)$/.exec(line);
    if (mode && !cur) {
      if (mode[1] === "old") modes.oldMode = mode[2] as string;
      else modes.newMode = mode[2] as string;
      continue;
    }
    if (!cur) continue;
    const t = line.charAt(0);
    if (t === " " || t === "+" || t === "-") cur.lines.push({ t, s: line.slice(1) });
  }
  return { hunks, ...modes };
}
