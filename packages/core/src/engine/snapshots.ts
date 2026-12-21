// Topic snapshots (protocol.md §3.4). Each is read from one consistent store state; its sequence is
// what the publish bus filters later changes against, so a snapshot plus its deltas never miss or
// repeat a change.
import {
  type CheckDefinition,
  type Checkout,
  type CheckRun,
  type DeskEntry,
  type HostId,
  type Item,
  type Project,
  ProviderId,
  type QueueEntry,
  type Receipt,
  type Request,
  type RunConfig,
  type RunFind,
  type RunSession,
  type Task,
  type TerminalSession,
  type Thread,
  type TopicName,
  type TopicRef,
  type Turn,
} from "@mythra/protocol";
import { readAgents } from "../delegation/agents-topic.ts";
import { fromRow, toChildTask } from "../delegation/tasks.ts";
import { followUpFromRow, launchFromRow, toFollowUp, toLaunch } from "../followups/records.ts";
import { parseWatermark } from "../store/hash.ts";
import type { Row, SqlParams } from "../store/messages.ts";
import type { Store } from "../store/store.ts";
import { deskEntriesFor, sortDesk } from "./desk.ts";
import { followUpDeskReadsFor, parseFollowUpDesk } from "./desk-follow-ups.ts";
import { notFound, unsupported } from "./errors.ts";
import type { FeaturePorts, ProviderPort } from "./ports.ts";
import type { TopicSnapshotRead } from "./publish.ts";
import { parseReview, reviewReadsFor } from "./review.ts";
import { featureForTopic } from "./routes.ts";
import {
  LIVE_TURN_STATUSES,
  loadSettings,
  parseDoc,
  parseDocs,
  type WorktreeRoots,
} from "./rows.ts";

export interface SnapshotContext {
  store: Store;
  hostId: HostId;
  worktreeRoots: WorktreeRoots;
  providers: ProviderPort;
  features: FeaturePorts;
}

const LIVE_RUN = "('awaitingApproval', 'preparing', 'running', 'stopping')";
const LIVE_CHECK = "('queued', 'preparing', 'running', 'verifying')";

const RUN_ORDER = "ORDER BY coalesce(started_at, ''), id";
const LATEST_RECEIPT = "SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE id = ?";
/** The check runs of the Receipts a subquery names. Its parameters are needed twice. */
const runsNamedBy = (receipts: string) =>
  ["checkRunIds", "reproRunIds"]
    .map(
      (k) =>
        `SELECT j.value FROM receipts r, json_each(r.doc, '$.${k}') j WHERE r.id IN (${receipts})`,
    )
    .join(" UNION ALL ");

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
        {
          sql: "SELECT doc FROM check_definitions WHERE project_id = ? ORDER BY id",
          params: [id],
        },
        { sql: "SELECT doc FROM run_configs WHERE project_id = ?", params: [id] },
        // The latest find; a dismissed one hides the suggestion rather than an older one showing.
        {
          sql: "SELECT doc FROM run_finds WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
          params: [id],
        },
      ]);
      const project = parseDoc<Project>(results[0]?.[0]);
      if (!project) throw notFound("project", id);
      const snapshot = {
        project,
        checks: parseDocs<CheckDefinition>(results[2] ?? []),
        checkouts: parseDocs<Checkout>(results[1] ?? []),
        runConfig: parseDoc<RunConfig>(results[3]?.[0]) ?? {
          projectId: id,
          run: null,
          beforeEachRun: null,
        },
        runFind: visibleFind(parseDoc<RunFind>(results[4]?.[0])),
      };
      return done(snapshot, watermark, [`project:${id}`]);
    }
    case "task": {
      const id = String(ref.taskId);
      // The task's attempts, each with its latest Receipt and the check runs that one names.
      const here = "task_id = ? AND json_extract(doc, '$.removedAt') IS NULL";
      const latest = `SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE ${here}`;
      const { watermark, results } = await store.read([
        { sql: "SELECT doc FROM tasks WHERE id = ?", params: [id] },
        { sql: `SELECT doc FROM threads WHERE ${here} ORDER BY created_at, id`, params: [id] },
        {
          sql: `SELECT doc FROM receipts WHERE id IN (${latest}) ORDER BY created_at, id`,
          params: [id],
        },
        {
          sql: `SELECT doc FROM check_runs WHERE id IN (${runsNamedBy(latest)}) ${RUN_ORDER}`,
          params: [id, id],
        },
      ]);
      const task = parseDoc<Task>(results[0]?.[0]);
      if (!task) throw notFound("task", id);
      const threads = parseDocs<Thread>(results[1] ?? []);
      const snapshot = {
        task,
        criteria: [],
        evaluations: [],
        threads,
        receipts: parseDocs<Receipt>(results[2] ?? []),
        checkRuns: parseDocs<CheckRun>(results[3] ?? []),
      };
      return done(snapshot, watermark, [`task:${id}`]);
    }
    case "thread":
      return threadSnapshot(store, String(ref.threadId));
    case "desk":
      return deskSnapshot(ctx);
    case "agents": {
      const r = await readAgents(store);
      return done(r.snapshot, r.watermark, r.interest);
    }
    case "settings": {
      const watermark = await store.watermark();
      const { settings } = await loadSettings(store, ctx.worktreeRoots);
      return done({ settings }, watermark, ["settings"]);
    }
    case "providers": {
      const watermark = await store.watermark();
      const providers = ProviderId.options.flatMap((p) => ctx.providers.info(p) ?? []);
      return done({ providers }, watermark, ["providers"]);
    }
    default: {
      const feature = featureForTopic(ref.topic as TopicName);
      const port = feature ? ctx.features[feature] : null;
      if (!port?.topic) throw unsupported(`the ${ref.topic} topic`);
      // The watermark first: a change committed while the feature reads is then delivered again
      // as a delta (an idempotent upsert, or output the client places by offset), never lost.
      const watermark = await store.watermark();
      const r = await port.topic(topic);
      return done(r.snapshot, watermark, r.interest);
    }
  }
}

function visibleFind(f: RunFind | null): RunFind | null {
  return f && f.status !== "dismissed" ? f : null;
}

/** Reads named queries from one consistent store state; each result is found by its name. */
async function readNamed<K extends string>(
  store: Store,
  queries: Record<K, { sql: string; params?: SqlParams }>,
): Promise<{ watermark: string; rows: Record<K, Row[]> }> {
  const names = Object.keys(queries) as K[];
  const { watermark, results } = await store.read(names.map((n) => queries[n]));
  const rows = Object.fromEntries(names.map((n, i) => [n, results[i] ?? []])) as Record<K, Row[]>;
  return { watermark, rows };
}

async function threadSnapshot(store: Store, id: string): Promise<TopicSnapshotRead> {
  const t = [id];
  const { watermark, rows } = await readNamed(store, {
    thread: { sql: "SELECT doc FROM threads WHERE id = ?", params: t },
    turns: {
      sql: `SELECT doc FROM turns WHERE thread_id = ? AND (status IN ${LIVE_TURN_STATUSES} OR id IN
              (SELECT id FROM turns WHERE thread_id = ? AND status NOT IN ${LIVE_TURN_STATUSES}
               ORDER BY seq DESC LIMIT ${TERMINAL_TURNS_IN_SNAPSHOT})) ORDER BY seq`,
      params: [id, id],
    },
    queue: {
      sql: `SELECT doc FROM queue_entries WHERE thread_id = ?
              AND state IN ('pending', 'held', 'dispatching') ORDER BY position, created_at`,
      params: t,
    },
    requests: {
      sql: `SELECT doc FROM requests WHERE thread_id = ? AND state IN ('open', 'claimed')
              ORDER BY created_at, id`,
      params: t,
    },
    items: {
      sql: `SELECT doc FROM items WHERE thread_id = ? ORDER BY seq DESC LIMIT ${ITEMS_IN_SNAPSHOT + 1}`,
      params: t,
    },
    draft: { sql: "SELECT doc FROM drafts WHERE thread_id = ?", params: t },
    checkout: {
      sql: "SELECT doc FROM checkouts WHERE id = (SELECT checkout_id FROM threads WHERE id = ?)",
      params: t,
    },
    // Run sessions on the thread's checkout: the live one and the last that ended.
    runSessions: {
      sql: `SELECT doc FROM run_sessions WHERE checkout_id = (SELECT checkout_id FROM threads WHERE id = ?)
              AND (status IN ${LIVE_RUN} OR id = (SELECT id FROM run_sessions
                WHERE checkout_id = (SELECT checkout_id FROM threads WHERE id = ?)
                  AND status NOT IN ${LIVE_RUN} ORDER BY ended_at DESC, id DESC LIMIT 1))
              ORDER BY started_at, id`,
      params: [id, id],
    },
    terminals: {
      sql: `SELECT doc FROM terminal_sessions WHERE thread_id = ? AND status != 'closed'
              ORDER BY id`,
      params: t,
    },
    // Check runs: the running ones, the latest of each check on each target, and the ones the
    // latest Receipt names (a base run may belong to another attempt of the task).
    checkRuns: {
      sql: `SELECT doc FROM check_runs WHERE (thread_id = ? AND (status IN ${LIVE_CHECK} OR id IN
              (SELECT id FROM (SELECT id, row_number() OVER
                 (PARTITION BY check_id, json_extract(doc, '$.target')
                 ORDER BY coalesce(started_at, '') DESC, id DESC) AS n
               FROM check_runs WHERE thread_id = ?) WHERE n = 1)))
              OR id IN (${runsNamedBy(LATEST_RECEIPT)}) ${RUN_ORDER}`,
      params: [id, id, id, id],
    },
    // Managed sub-agents (subagents.md §3.1): this thread's tasks, and the task that made it.
    children: {
      sql: "SELECT * FROM delegated_tasks WHERE parent_thread_id = ? ORDER BY created_at, id",
      params: t,
    },
    parent: {
      sql: `SELECT * FROM delegated_tasks WHERE child_thread_id = ?
              ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      params: t,
    },
    // Follow-ups this thread owns or is watched by (open, and the last 20 ended), the threads it
    // launched, and the launch that made it (followups.md §3).
    followUps: {
      sql: `SELECT * FROM follow_ups WHERE (owner_thread_id = ? OR thread_id = ?)
              AND (status IN ('waiting', 'fired') OR id IN (SELECT id FROM follow_ups
                WHERE (owner_thread_id = ? OR thread_id = ?) AND status IN ('done', 'cancelled')
                ORDER BY coalesce(ended_at, created_at) DESC LIMIT 20))
              ORDER BY created_at, id`,
      params: [id, id, id, id],
    },
    launches: {
      sql: "SELECT * FROM thread_launches WHERE launcher_thread_id = ? ORDER BY created_at, id",
      params: t,
    },
    launchedBy: { sql: "SELECT * FROM thread_launches WHERE thread_id = ?", params: t },
    latestReceipt: {
      sql: "SELECT doc FROM receipts WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
      params: t,
    },
  });
  const thread = parseDoc<Thread>(rows.thread[0]);
  // A thread bulk cleanup removed is gone (protocol.md §5.3b).
  if (!thread || thread.removedAt) throw notFound("thread", id);
  const items = parseDocs<Item>(rows.items.slice(0, ITEMS_IN_SNAPSHOT)).reverse();
  const checkout = parseDoc<Checkout>(rows.checkout[0]);
  const parent = rows.parent[0];
  const launchedBy = rows.launchedBy[0];
  const snapshot = {
    thread,
    turns: parseDocs<Turn>(rows.turns),
    queue: parseDocs<QueueEntry>(rows.queue),
    requests: parseDocs<Request>(rows.requests),
    items,
    itemsHasMore: rows.items.length > ITEMS_IN_SNAPSHOT,
    draft: parseDoc(rows.draft[0]),
    checkout,
    latestReceipt: parseDoc<Receipt>(rows.latestReceipt[0]),
    checkRuns: parseDocs<CheckRun>(rows.checkRuns),
    children: rows.children.map((r) => toChildTask(fromRow(r))),
    parent: parent ? toChildTask(fromRow(parent)) : null,
    followUps: rows.followUps.map((r) => toFollowUp(followUpFromRow(r))),
    launches: rows.launches.map((r) => toLaunch(launchFromRow(r))),
    launchedBy: launchedBy ? toLaunch(launchFromRow(launchedBy)) : null,
    runSessions: parseDocs<RunSession>(rows.runSessions),
    terminals: parseDocs<TerminalSession>(rows.terminals),
  };
  const interest = [`thread:${id}`, ...(checkout ? [`checkout:${checkout.id}`] : [])];
  return done(snapshot, watermark, interest);
}

/**
 * Threads that can have a Desk entry: not idle (lifecycle.md §11), with a Receipt to review, or
 * owning held results or waiting follow-ups. Only those are read.
 */
const BUSY = `SELECT id FROM threads WHERE state = 'open' AND (json_extract(doc, '$.activity') != 'idle'
  OR (json_extract(doc, '$.review') = 'unreviewed' AND json_extract(doc, '$.latestReceiptId') IS NOT NULL)
  OR id IN (SELECT owner_thread_id FROM follow_ups WHERE status = 'waiting')
  OR id IN (SELECT parent_thread_id FROM parent_wakes WHERE state = 'held'))`;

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
    ...reviewReadsFor(BUSY),
    ...followUpDeskReadsFor(BUSY),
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
          review: parseReview(thread.id, results[6] ?? [], results[7] ?? []),
          followUps: parseFollowUpDesk(thread.id, results[8] ?? [], results[9] ?? []),
        },
        ctx.hostId,
      ),
    );
  }
  return done({ entries: sortDesk(entries) }, watermark, ["desk"]);
}
