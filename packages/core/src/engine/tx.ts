// One command's transaction, as it's built: domain writes, the ordered change records (each with the
// topics it's published on), the revisions it bumps, and hooks that run only after commit.
import type {
  Checkout,
  Criterion,
  DeltaOpInput,
  Draft,
  Item,
  Project,
  QueueEntry,
  Request,
  Settings,
  Task,
  Thread,
  Turn,
} from "@mythra/protocol";
import type { Write } from "../store/messages.ts";
import { insertRow, type RowInput, updateRows, upsertRow } from "../store/sql.ts";

/** Topic keys: `projects`, `project:<id>`, `thread:<id>`, `task:<id>`, `checkout:<id>`, `desk`, `settings`. */
export type Routes = readonly string[];

export class Tx {
  readonly writes: Write[] = [];
  readonly changes: DeltaOpInput[] = [];
  readonly routes: Routes[] = [];
  readonly revs: Record<string, number> = {};
  readonly hooks: (() => void | Promise<void>)[] = [];
  /** The command's result, stored on its receipt. */
  result: unknown = {};

  write(...w: Write[]): void {
    this.writes.push(...w);
  }

  change(op: DeltaOpInput, routes: Routes): void {
    this.changes.push(op);
    this.routes.push(routes);
  }

  /** Runs after commit, in order; never for a duplicate or a rolled-back transaction. */
  afterCommit(fn: () => void | Promise<void>): void {
    this.hooks.push(fn);
  }
}

/** Adds a finished step's transaction (another thread's, made by this command) to this one. */
export function mergeTx(into: Tx, from: Tx): void {
  into.write(...from.writes);
  from.changes.forEach((c, i) => {
    into.change(c, from.routes[i] ?? []);
  });
  Object.assign(into.revs, from.revs);
  for (const h of from.hooks) into.afterCommit(h);
}

interface AggregateSpec<T> {
  table: string;
  /** Columns set on insert, besides id, rev and doc. */
  insert(e: T): RowInput;
  /** Columns that can change later. */
  update(e: T): RowInput;
  routes(e: T): Routes;
}

const projectSpec: AggregateSpec<Project> = {
  table: "projects",
  insert: (p) => ({
    host_id: p.hostId,
    path: p.path,
    kind: p.kind,
    state: p.state,
    created_at: p.createdAt,
    builtin: p.builtin,
  }),
  update: (p) => ({ path: p.path, kind: p.kind, state: p.state }),
  routes: (p) => ["projects", `project:${p.id}`],
};

const checkoutSpec: AggregateSpec<Checkout> = {
  table: "checkouts",
  insert: (c) => ({
    project_id: c.projectId,
    kind: c.kind,
    path: c.path,
    identity: c.identity,
    setup: c.setup,
    created_at: c.createdAt,
  }),
  update: (c) => ({ path: c.path, identity: c.identity, setup: c.setup }),
  routes: (c) => [`project:${c.projectId}`, `checkout:${c.id}`],
};

const taskSpec: AggregateSpec<Task> = {
  table: "tasks",
  insert: (t) => ({
    project_id: t.projectId,
    kind: t.parentChildTaskId ? "delegated" : "user",
    state: t.state,
    parent_child_task_id: t.parentChildTaskId,
    created_at: t.createdAt,
  }),
  update: (t) => ({ state: t.state }),
  routes: (t) => [`task:${t.id}`],
};

const criterionSpec: AggregateSpec<Criterion> = {
  table: "criteria",
  insert: (c) => ({ task_id: c.taskId, kind: c.kind, version: c.version, removed: c.removed }),
  update: (c) => ({ version: c.version, removed: c.removed }),
  routes: (c) => [`task:${c.taskId}`],
};

const threadSpec: AggregateSpec<Thread> = {
  table: "threads",
  // Top-level threads only: child threads (parent, root, depth columns) are written by delegation.
  insert: (t) => ({
    project_id: t.projectId,
    task_id: t.taskId,
    checkout_id: t.checkoutId,
    state: t.state,
    lineage_kind: t.lineage.kind,
    root_thread_id: t.id,
    created_at: t.createdAt,
    updated_at: t.updatedAt,
    active_turn_id: t.activeTurnId,
  }),
  update: (t) => ({
    checkout_id: t.checkoutId,
    state: t.state,
    active_turn_id: t.activeTurnId,
    updated_at: t.updatedAt,
  }),
  routes: (t) => [`thread:${t.id}`, `task:${t.taskId}`],
};

const turnSpec: AggregateSpec<Turn> = {
  table: "turns",
  insert: (t) => ({
    thread_id: t.threadId,
    seq: t.seq,
    status: t.status,
    delivery: t.delivery,
    origin: t.origin,
    runtime_generation: t.runtime.generation,
    queue_entry_id: t.queueEntryId,
    retry_of: t.retryOf,
    created_at: t.createdAt,
    started_at: t.startedAt,
    ended_at: t.endedAt,
  }),
  update: (t) => ({
    status: t.status,
    delivery: t.delivery,
    runtime_generation: t.runtime.generation,
    started_at: t.startedAt ?? null,
    ended_at: t.endedAt ?? null,
  }),
  routes: (t) => [`thread:${t.threadId}`],
};

const queueSpec: AggregateSpec<QueueEntry> = {
  table: "queue_entries",
  insert: (q) => ({
    thread_id: q.threadId,
    position: q.position,
    state: q.state,
    dispatched_turn_id: q.dispatchedTurnId,
    created_at: q.createdAt,
  }),
  update: (q) => ({
    position: q.position,
    state: q.state,
    dispatched_turn_id: q.dispatchedTurnId ?? null,
  }),
  routes: (q) => [`thread:${q.threadId}`],
};

const requestSpec: AggregateSpec<Request> = {
  table: "requests",
  insert: (r) => ({
    thread_id: r.threadId,
    turn_id: r.turnId,
    runtime_generation: r.runtimeGeneration,
    kind: r.kind,
    state: r.state,
    claimed_by: r.claim?.by,
    claimed_at: r.claim?.at,
    created_at: r.createdAt,
  }),
  update: (r) => ({
    state: r.state,
    claimed_by: r.claim?.by ?? null,
    claimed_at: r.claim?.at ?? null,
  }),
  routes: (r) => [`thread:${r.threadId}`],
};

const AGGREGATES = {
  project: projectSpec,
  checkout: checkoutSpec,
  task: taskSpec,
  criterion: criterionSpec,
  thread: threadSpec,
  turn: turnSpec,
  queueEntry: queueSpec,
  request: requestSpec,
} as const;

export interface AggregateMap {
  project: Project;
  checkout: Checkout;
  task: Task;
  criterion: Criterion;
  thread: Thread;
  turn: Turn;
  queueEntry: QueueEntry;
  request: Request;
}
export type AggregateKind = keyof AggregateMap;

/**
 * Writes an aggregate with a compare-and-set on its revision: `prevRev` null inserts it at rev 0,
 * otherwise the row must still be at `prevRev` or the whole transaction rolls back. Returns the
 * entity at its new revision.
 */
export function putAggregate<K extends AggregateKind>(
  tx: Tx,
  kind: K,
  entity: AggregateMap[K],
  prevRev: number | null,
  extraRoutes: Routes = [],
): AggregateMap[K] {
  const spec = AGGREGATES[kind] as unknown as AggregateSpec<AggregateMap[K]>;
  const next = { ...entity, rev: prevRev === null ? 0 : prevRev + 1 };
  if (prevRev === null) {
    tx.write(insertRow(spec.table, { id: next.id, rev: 0, ...spec.insert(next), doc: next }));
  } else {
    tx.write(
      updateRows(
        spec.table,
        { ...spec.update(next), rev: next.rev, doc: next },
        { id: next.id, rev: prevRev },
        1,
      ),
    );
  }
  tx.change({ op: "upsert", ref: { type: kind, id: next.id }, value: next }, [
    ...spec.routes(next),
    ...extraRoutes,
  ]);
  tx.revs[`${kind}:${next.id}`] = next.rev;
  return next;
}

export function putItem(tx: Tx, item: Item, isNew: boolean): void {
  if (isNew) {
    tx.write(
      insertRow("items", {
        id: item.id,
        thread_id: item.threadId,
        turn_id: item.turnId,
        seq: item.seq,
        type: item.type,
        at: item.at,
        doc: item,
      }),
    );
  } else {
    tx.write(updateRows("items", { doc: item }, { id: item.id }, 1));
  }
  tx.change({ op: "upsert", ref: { type: "item", id: item.id }, value: item }, [
    `thread:${item.threadId}`,
  ]);
}

/** Streaming text: appended in SQL so the engine never rewrites a long item to add a few words. */
export function appendItemText(tx: Tx, threadId: string, itemId: string, text: string): void {
  tx.write({
    sql: `UPDATE items SET body = json_set(doc, '$.text', json_extract(doc, '$.text') || ?),
            packed = NULL WHERE id = ?`,
    params: [text, itemId],
    expectChanges: 1,
  });
  tx.change({ op: "text", itemId, field: "text", append: text }, [`thread:${threadId}`]);
}

export function putDraft(tx: Tx, draft: Draft): void {
  tx.write(
    upsertRow(
      "drafts",
      {
        thread_id: draft.threadId,
        draft_rev: draft.draftRev,
        updated_at: draft.updatedAt,
        updated_by: draft.updatedBy,
        doc: draft,
      },
      ["thread_id"],
    ),
  );
  tx.change({ op: "upsert", ref: { type: "draft", id: draft.threadId }, value: draft }, [
    `thread:${draft.threadId}`,
  ]);
}

/** Settings are one row; before the first write they're the defaults at revision 0. */
export function putSettings(
  tx: Tx,
  settings: Settings,
  stored: boolean,
  hostId: string,
  at: string,
): Settings {
  const next = { ...settings, rev: settings.rev + 1 };
  if (!stored) {
    tx.write(insertRow("settings", { id: 1, rev: next.rev, updated_at: at, doc: next }));
  } else {
    tx.write(
      updateRows(
        "settings",
        { rev: next.rev, updated_at: at, doc: next },
        { id: 1, rev: settings.rev },
        1,
      ),
    );
  }
  tx.change({ op: "upsert", ref: { type: "settings", id: hostId }, value: next }, ["settings"]);
  tx.revs[`settings:${hostId}`] = next.rev;
  return next;
}
