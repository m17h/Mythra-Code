// Topic snapshots (protocol.md §3.4). Each is read from one consistent store state; its sequence is
// what the publish bus filters later changes against, so a snapshot plus its deltas never miss or
// repeat a change.
import {
  type Checkout,
  type DeskEntry,
  type HostId,
  type Item,
  type Project,
  ProviderId,
  type QueueEntry,
  type Request,
  type Task,
  type Thread,
  type TopicRef,
  type Turn,
} from "@mythra/protocol";
import { fromRow, toChildTask } from "../delegation/tasks.ts";
import { parseWatermark } from "../store/hash.ts";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";
import { deskEntriesFor, sortDesk } from "./desk.ts";
import { notFound, unsupported } from "./errors.ts";
import type { ProviderPort } from "./ports.ts";
import type { TopicSnapshotRead } from "./publish.ts";
import { LIVE_TURN_STATUSES, loadSettings, parseDoc, parseDocs } from "./rows.ts";

export interface SnapshotContext {
  store: Store;
  hostId: HostId;
  worktreeRoot: string;
  providers: ProviderPort;
}

const ITEMS_IN_SNAPSHOT = 100;
const TERMINAL_TURNS_IN_SNAPSHOT = 20;

function done(snapshot: unknown, watermark: string, interest: string[]): TopicSnapshotRead {
  return { snapshot, watermark, seq: parseWatermark(watermark)?.seq ?? 0, interest };
}

/** TopicRef with its params spelled out (the Zod union infers them loosely). */
interface RefParams {
  topic: string;
  projectId?: string;
  taskId?: string;
  threadId?: string;
}

export async function readTopic(ctx: SnapshotContext, topic: TopicRef): Promise<TopicSnapshotRead> {
  const { store } = ctx;
  const ref = topic as RefParams;
  switch (ref.topic) {
    case "projects": {
      const { watermark, results } = await store.read([
        { sql: "SELECT doc FROM projects WHERE state != 'removed' ORDER BY created_at, id" },
      ]);
      return done({ projects: parseDocs<Project>(results[0] ?? []) }, watermark, ["projects"]);
    }
    case "project": {
      const id = String(ref.projectId);
      const { watermark, results } = await store.read([
        { sql: "SELECT doc FROM projects WHERE id = ?", params: [id] },
        { sql: "SELECT doc FROM checkouts WHERE project_id = ? ORDER BY created_at", params: [id] },
      ]);
      const project = parseDoc<Project>(results[0]?.[0]);
      if (!project) throw notFound("project", id);
      const snapshot = {
        project,
        checks: [],
        checkouts: parseDocs<Checkout>(results[1] ?? []),
        runConfig: { projectId: id, run: null, beforeEachRun: null },
        runFind: null,
      };
      return done(snapshot, watermark, [`project:${id}`]);
    }
    case "task": {
      const id = String(ref.taskId);
      const { watermark, results } = await store.read([
        { sql: "SELECT doc FROM tasks WHERE id = ?", params: [id] },
        { sql: "SELECT doc FROM threads WHERE task_id = ? ORDER BY created_at", params: [id] },
      ]);
      const task = parseDoc<Task>(results[0]?.[0]);
      if (!task) throw notFound("task", id);
      const threads = parseDocs<Thread>(results[1] ?? []);
      const snapshot = {
        task,
        criteria: [],
        evaluations: [],
        threads,
        receipts: [],
        checkRuns: [],
      };
      return done(snapshot, watermark, [`task:${id}`]);
    }
    case "thread":
      return threadSnapshot(store, String(ref.threadId));
    case "desk":
      return deskSnapshot(ctx);
    case "settings": {
      const watermark = await store.watermark();
      const { settings } = await loadSettings(store, ctx.worktreeRoot);
      return done({ settings }, watermark, ["settings"]);
    }
    case "providers": {
      const watermark = await store.watermark();
      const providers = ProviderId.options.flatMap((p) => ctx.providers.info(p) ?? []);
      return done({ providers }, watermark, ["providers"]);
    }
    default:
      throw unsupported(`the ${ref.topic} topic`);
  }
}

async function threadSnapshot(store: Store, id: string): Promise<TopicSnapshotRead> {
  const t = [id];
  const { watermark, results } = await store.read([
    { sql: "SELECT doc FROM threads WHERE id = ?", params: t },
    {
      sql: `SELECT doc FROM turns WHERE thread_id = ? AND (status IN ${LIVE_TURN_STATUSES} OR id IN
              (SELECT id FROM turns WHERE thread_id = ? AND status NOT IN ${LIVE_TURN_STATUSES}
               ORDER BY seq DESC LIMIT ${TERMINAL_TURNS_IN_SNAPSHOT})) ORDER BY seq`,
      params: [id, id],
    },
    {
      sql: `SELECT doc FROM queue_entries WHERE thread_id = ?
              AND state IN ('pending', 'held', 'dispatching') ORDER BY position, created_at`,
      params: t,
    },
    {
      sql: `SELECT doc FROM requests WHERE thread_id = ? AND state IN ('open', 'claimed')
              ORDER BY created_at, id`,
      params: t,
    },
    {
      sql: `SELECT doc FROM items WHERE thread_id = ? ORDER BY seq DESC LIMIT ${ITEMS_IN_SNAPSHOT + 1}`,
      params: t,
    },
    { sql: "SELECT doc FROM drafts WHERE thread_id = ?", params: t },
    {
      sql: "SELECT doc FROM checkouts WHERE id = (SELECT checkout_id FROM threads WHERE id = ?)",
      params: t,
    },
    // Managed sub-agents (subagents.md §3.1): this thread's tasks, and the task that made it.
    {
      sql: "SELECT * FROM delegated_tasks WHERE parent_thread_id = ? ORDER BY created_at, id",
      params: t,
    },
    {
      sql: `SELECT * FROM delegated_tasks WHERE child_thread_id = ?
              ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      params: t,
    },
  ]);
  const thread = parseDoc<Thread>(results[0]?.[0]);
  if (!thread) throw notFound("thread", id);
  const itemRows = results[4] ?? [];
  const items = parseDocs<Item>(itemRows.slice(0, ITEMS_IN_SNAPSHOT)).reverse();
  const checkout = parseDoc<Checkout>(results[6]?.[0]);
  const snapshot = {
    thread,
    turns: parseDocs<Turn>(results[1] ?? []),
    queue: parseDocs<QueueEntry>(results[2] ?? []),
    requests: parseDocs<Request>(results[3] ?? []),
    items,
    itemsHasMore: itemRows.length > ITEMS_IN_SNAPSHOT,
    draft: parseDoc(results[5]?.[0]),
    checkout,
    latestReceipt: null,
    checkRuns: [],
    children: (results[7] ?? []).map((r) => toChildTask(fromRow(r))),
    parent: results[8]?.[0] ? toChildTask(fromRow(results[8][0])) : null,
    runSessions: [],
    terminals: [],
  };
  const interest = [`thread:${id}`, ...(checkout ? [`checkout:${checkout.id}`] : [])];
  return done(snapshot, watermark, interest);
}

/** Threads with any Desk entry are never idle (lifecycle.md §11), so only those are read. */
const BUSY = `SELECT id FROM threads WHERE state = 'open' AND json_extract(doc, '$.activity') != 'idle'`;

async function deskSnapshot(ctx: SnapshotContext): Promise<TopicSnapshotRead> {
  const { watermark, results } = await ctx.store.read([
    { sql: `SELECT doc FROM threads WHERE id IN (${BUSY})` },
    {
      sql: `SELECT doc FROM projects WHERE id IN (SELECT project_id FROM threads WHERE id IN (${BUSY}))`,
    },
    {
      sql: `SELECT doc FROM checkouts WHERE id IN (SELECT checkout_id FROM threads WHERE id IN (${BUSY}))`,
    },
    {
      sql: `SELECT doc FROM turns WHERE status IN ${LIVE_TURN_STATUSES} AND thread_id IN (${BUSY})`,
    },
    {
      sql: `SELECT doc FROM requests WHERE state IN ('open', 'claimed') AND thread_id IN (${BUSY})
              ORDER BY created_at, id`,
    },
    {
      sql: `SELECT doc FROM queue_entries WHERE state IN ('pending', 'held', 'dispatching')
              AND thread_id IN (${BUSY}) ORDER BY position, created_at`,
    },
  ]);
  const byId = <T extends { id: string }>(rows: Row[] | undefined) =>
    new Map(parseDocs<T>(rows ?? []).map((x) => [x.id, x]));
  const projects = byId<Project>(results[1]);
  const checkouts = byId<Checkout>(results[2]);
  const turns = parseDocs<Turn>(results[3] ?? []);
  const requests = parseDocs<Request>(results[4] ?? []);
  const queue = parseDocs<QueueEntry>(results[5] ?? []);
  const entries: DeskEntry[] = [];
  for (const thread of parseDocs<Thread>(results[0] ?? [])) {
    const project = projects.get(thread.projectId);
    if (!project) continue;
    entries.push(
      ...deskEntriesFor(
        {
          thread,
          project,
          checkout: thread.checkoutId ? (checkouts.get(thread.checkoutId) ?? null) : null,
          activeTurn: turns.find((x) => x.threadId === thread.id) ?? null,
          requests: requests.filter((x) => x.threadId === thread.id),
          queue: queue.filter((x) => x.threadId === thread.id),
        },
        ctx.hostId,
      ),
    );
  }
  return done({ entries: sortDesk(entries) }, watermark, ["desk"]);
}
