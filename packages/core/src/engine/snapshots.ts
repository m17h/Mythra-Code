// Topic snapshots (protocol.md §3.4). Each is read from one consistent store state; its sequence is
// what the publish bus filters later changes against, so a snapshot plus its deltas never miss or
// repeat a change.
import {
  type CheckDefinition,
  type Checkout,
  type DeskEntry,
  type Finding,
  type HostId,
  type Item,
  type Project,
  ProviderId,
  type QueueEntry,
  type Request,
  type ReviewRun,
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
import { fromRow, TERMINAL_SQL, toChildTask } from "../delegation/tasks.ts";
import type { LiveTrees } from "../evidence/live-trees.ts";
import { evidenceQueries, oneThread, threadsOfTask, toEvidence } from "../evidence/read.ts";
import { followUpFromRow, launchFromRow, toFollowUp, toLaunch } from "../followups/records.ts";
import { parseWatermark } from "../store/hash.ts";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";
import { attentionReadFor, parseAttention } from "./attention.ts";
import { deskEntriesFor, sortDesk } from "./desk.ts";
import { followUpDeskReadsFor, parseFollowUpDesk } from "./desk-follow-ups.ts";
import { notFound, unsupported } from "./errors.ts";
import type { RecentlyFinished } from "./finished-work.ts";
import { firstPage, turnsWithin } from "./item-turns.ts";
import type { FeaturePorts, ProviderPort } from "./ports.ts";
import type { TopicSnapshotRead } from "./publish.ts";
import { parseReview, reviewReadsFor } from "./review.ts";
import { featureForTopic } from "./routes.ts";
import {
  LIVE_TURN_STATUSES,
  loadSettings,
  parseDoc,
  parseDocs,
  readNamed,
  type WorktreeRoots,
} from "./rows.ts";
import { runConfigFrom } from "./run-config.ts";

export interface SnapshotContext {
  store: Store;
  hostId: HostId;
  trees: LiveTrees;
  worktreeRoots: WorktreeRoots;
  providers: ProviderPort;
  features: FeaturePorts;
  finished: RecentlyFinished;
}

const LIVE_RUN = "('awaitingApproval', 'preparing', 'running', 'stopping')";

const ITEMS_IN_SNAPSHOT = 100;
const TERMINAL_TURNS_IN_SNAPSHOT = 20;
/** Second opinions of one attempt that the task shows, newest first, with what they found. */
const REVIEWS_IN_SNAPSHOT = 10;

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
        runConfig: runConfigFrom(id, results[3]?.[0]),
        runFind: visibleFind(parseDoc<RunFind>(results[4]?.[0])),
      };
      return done(snapshot, watermark, [`project:${id}`]);
    }
    case "task":
      return taskSnapshot(ctx, String(ref.taskId));
    case "thread":
      return threadSnapshot(ctx, String(ref.threadId));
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

/** A task, its done criteria, and every attempt's evidence, findings and reviews (§5.4 to §5.4b). */
async function taskSnapshot(ctx: SnapshotContext, id: string): Promise<TopicSnapshotRead> {
  const attempts = threadsOfTask(id);
  const { watermark, rows } = await readNamed(ctx.store, {
    task: { sql: "SELECT doc FROM tasks WHERE id = ?", params: [id] },
    threads: {
      sql: `SELECT doc FROM threads WHERE id IN (${attempts.ids}) ORDER BY created_at, id`,
      params: { of: attempts.of },
    },
    findings: {
      sql: `SELECT doc FROM findings WHERE thread_id IN (${attempts.ids}) ORDER BY created_at, id`,
      params: { of: attempts.of },
    },
    ...evidenceQueries(attempts),
    reviewRuns: {
      sql: `SELECT doc FROM (SELECT doc, started_at, id, row_number() OVER
          (PARTITION BY thread_id ORDER BY started_at DESC, id DESC) AS n
        FROM review_runs WHERE thread_id IN (${attempts.ids}))
        WHERE n <= ${REVIEWS_IN_SNAPSHOT} ORDER BY started_at, id`,
      params: { of: attempts.of },
    },
  });
  const task = parseDoc<Task>(rows.task[0]);
  if (!task) throw notFound("task", id);
  const threads = parseDocs<Thread>(rows.threads);
  const snapshot = {
    task,
    threads,
    ...toEvidence(rows, ctx.trees),
    findings: parseDocs<Finding>(rows.findings),
    reviewRuns: parseDocs<ReviewRun>(rows.reviewRuns),
  };
  return done(snapshot, watermark, [`task:${id}`, ...threads.map((t) => `thread:${t.id}`)]);
}

async function threadSnapshot(ctx: SnapshotContext, id: string): Promise<TopicSnapshotRead> {
  const t = [id];
  const { files, receipts, checkRuns } = evidenceQueries(oneThread(id));
  const { watermark, rows } = await readNamed(ctx.store, {
    files,
    receipts,
    checkRuns,
    thread: { sql: "SELECT doc FROM threads WHERE id = ?", params: t },
    turns: {
      sql: `SELECT doc FROM turns WHERE thread_id = ? AND (status IN ${LIVE_TURN_STATUSES} OR id IN
              (SELECT id FROM turns WHERE thread_id = ? AND status NOT IN ${LIVE_TURN_STATUSES}
               ORDER BY seq DESC LIMIT ${TERMINAL_TURNS_IN_SNAPSHOT}) OR id IN
              (${turnsWithin(`SELECT turn_id FROM (SELECT turn_id FROM items WHERE thread_id = ?
                 ORDER BY seq DESC LIMIT ${ITEMS_IN_SNAPSHOT})`)})) ORDER BY seq`,
      params: [id, id, id],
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
  });
  const thread = parseDoc<Thread>(rows.thread[0]);
  // A thread bulk cleanup removed is gone (protocol.md §5.3b).
  if (!thread || thread.removedAt) throw notFound("thread", id);
  const page = firstPage(rows.items, ITEMS_IN_SNAPSHOT);
  const items = parseDocs<Item>(page.rows).reverse();
  const checkout = parseDoc<Checkout>(rows.checkout[0]);
  const parent = rows.parent[0];
  const launchedBy = rows.launchedBy[0];
  const evidence = toEvidence(rows, ctx.trees);
  const snapshot = {
    thread,
    turns: parseDocs<Turn>(rows.turns),
    queue: parseDocs<QueueEntry>(rows.queue),
    requests: parseDocs<Request>(rows.requests),
    items,
    itemsHasMore: page.more,
    draft: parseDoc(rows.draft[0]),
    checkout,
    latestReceipt: evidence.receipts[0] ?? null,
    checkRuns: evidence.checkRuns,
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
 * Threads that can have a Desk entry: not idle (lifecycle.md §11), with a Receipt to review, with work
 * that ended unseen, or owning held results, waiting follow-ups or sub-agents at work. Only those are read. Finding them looks at every
 * thread, so it's done once and the other reads take their ids.
 */
const BUSY_THREADS = `SELECT id, doc FROM threads WHERE state = 'open' AND (json_extract(doc, '$.activity') != 'idle'
  OR (json_extract(doc, '$.review') = 'unreviewed' AND json_extract(doc, '$.latestReceiptId') IS NOT NULL)
  OR id IN (SELECT thread_id FROM thread_attention WHERE finished IS NOT NULL)
  OR id IN (SELECT parent_thread_id FROM delegated_tasks WHERE status NOT IN ${TERMINAL_SQL})
  OR id IN (SELECT owner_thread_id FROM follow_ups WHERE status = 'waiting')
  OR id IN (SELECT parent_thread_id FROM parent_wakes WHERE state = 'held'))`;

const BUSY = "SELECT value FROM json_each(:ids)";

async function deskSnapshot(ctx: SnapshotContext): Promise<TopicSnapshotRead> {
  const ofBusy: { sql: string }[] = [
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
    attentionReadFor(BUSY),
    ...followUpDeskReadsFor(BUSY),
  ];
  const { watermark, results } = await ctx.store.read([
    { sql: BUSY_THREADS },
    ...ofBusy.map(({ sql }) => ({ sql, idsOf: 0 })),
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
          attention: parseAttention(thread.id, results[8] ?? []),
          followUps: parseFollowUpDesk(thread.id, results.slice(9)),
        },
        ctx.hostId,
      ),
    );
  }
  const snapshot = { entries: sortDesk(entries), finished: [...ctx.finished.list] };
  return done(snapshot, watermark, ["desk"]);
}
