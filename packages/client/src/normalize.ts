// Turning wire payloads into store entries: topic snapshots (protocol.md §3.4) and delta ops (§3.2),
// each parsed tolerantly (tolerant.ts).
import {
  ENTITY_SCHEMAS,
  type EntityType,
  OutputOp,
  snapshotSchemaFor,
  TextOp,
  type TopicName,
  type TopicRef,
} from "@mythra/protocol";
import { type Entry, entityIdOf, entityIdOfRef, type OutputBuffer } from "./store.ts";
import { type OnceLog, tolerantParse } from "./tolerant.ts";
import { utf8Length } from "./utf8.ts";

/** A stable key per topic ref: "desk", "thread:thr_…", "project:prj_…". */
export function topicKey(ref: TopicRef): string {
  const { topic, ...params } = ref as { topic: string } & Record<string, string>;
  const values = Object.keys(params)
    .sort()
    .map((k) => params[k]);
  return [topic, ...values].join(":");
}

export interface NormalizedSnapshot {
  entries: Entry[];
  output?: { outputId: string; buffer: OutputBuffer };
  paging?: { threadId: string; hasMore: boolean };
}

/** Snapshot field → entity type, per topic. Arrays and single values both work; null is skipped. */
const SNAPSHOT_FIELDS: Record<TopicName, Record<string, EntityType>> = {
  engine: { engine: "engine" },
  providers: { providers: "provider" },
  projects: { projects: "project" },
  project: {
    project: "project",
    checks: "checkDefinition",
    checkouts: "checkout",
    runConfig: "runConfig",
    runFind: "runFind",
  },
  desk: { entries: "deskEntry" },
  task: {
    task: "task",
    criteria: "criterion",
    evaluations: "criterionEvaluation",
    threads: "thread",
    receipts: "receipt",
    checkRuns: "checkRun",
    findings: "finding",
    reviewRuns: "reviewRun",
  },
  thread: {
    thread: "thread",
    turns: "turn",
    queue: "queueEntry",
    requests: "request",
    items: "item",
    draft: "draft",
    checkout: "checkout",
    latestReceipt: "receipt",
    checkRuns: "checkRun",
    children: "childTask",
    parent: "childTask",
    followUps: "followUp",
    launches: "threadLaunch",
    launchedBy: "threadLaunch",
    runSessions: "runSession",
    terminals: "terminal",
  },
  output: {},
  usage: {
    summary: "usageSummary",
    budgets: "budget",
    limits: "providerLimit",
    credits: "providerCredits",
    history: "usageHistoryStatus",
  },
  agents: { children: "childTask", threads: "thread" },
  settings: { settings: "settings" },
  relay: { status: "relayStatus" },
  disk: { usage: "diskUsage" },
  github: { status: "githubStatus" },
  updates: { updates: "programUpdates" },
};

/** Parses a topic snapshot. Returns null (and logs) when it isn't readable even tolerantly. */
export function normalizeSnapshot(
  ref: TopicRef,
  raw: unknown,
  log: OnceLog,
  onError: (issues: unknown[]) => void,
): NormalizedSnapshot | null {
  const topic = ref.topic as TopicName;
  const parsed = tolerantParse<Record<string, unknown>>(
    snapshotSchemaFor(topic),
    raw,
    `snapshot ${topic}`,
    log,
  );
  if (!parsed.ok) {
    onError(parsed.issues);
    return null;
  }
  const snap = parsed.value;
  const entries: Entry[] = [];
  for (const [field, type] of Object.entries(SNAPSHOT_FIELDS[topic])) {
    const v = snap[field];
    const values = Array.isArray(v) ? v : v === null || v === undefined ? [] : [v];
    for (const value of values) entries.push({ type, id: entityIdOf(type, value), value });
  }
  const out: NormalizedSnapshot = { entries };
  const params = ref as { threadId?: string; outputId?: string };
  if (ref.topic === "thread") {
    out.paging = { threadId: String(params.threadId), hasMore: snap.itemsHasMore === true };
  }
  if (ref.topic === "output") {
    out.output = {
      outputId: String(params.outputId),
      buffer: {
        info: snap.output as OutputBuffer["info"],
        tail: String(snap.tail),
        tailOffset: Number(snap.tailOffset),
        endOffset: Number(snap.tailOffset) + utf8Length(String(snap.tail)),
      },
    };
  }
  return out;
}

export type ParsedOp =
  | { op: "upsert"; type: EntityType; id: string; value: unknown }
  | { op: "remove"; type: EntityType; id: string }
  | { op: "text"; itemId: string; append: string }
  | { op: "output"; outputId: string; offset: number; data: string };

/**
 * Parses one delta op. Ops this build can't use (an entity type or op kind from a newer engine) or
 * can't read are skipped with a log line, never thrown.
 */
export function parseOp(
  raw: unknown,
  log: OnceLog,
  warn: (m: string, d?: unknown) => void,
): ParsedOp | null {
  const o = (raw ?? {}) as {
    op?: unknown;
    ref?: { type?: unknown; id?: unknown };
    value?: unknown;
  };
  switch (o.op) {
    case "upsert":
    case "remove": {
      const type = o.ref?.type;
      const id = o.ref?.id;
      if (typeof type !== "string" || typeof id !== "string") break;
      if (!Object.hasOwn(ENTITY_SCHEMAS, type)) {
        log.warnOnce(
          `op-type|${type}`,
          `mythra client: skipping ${o.op} of unknown entity type ${JSON.stringify(type)}`,
        );
        return null;
      }
      const et = type as EntityType;
      if (o.op === "remove") return { op: "remove", type: et, id: entityIdOfRef(et, id) } as const;
      const parsed = tolerantParse(ENTITY_SCHEMAS[et], o.value, `upsert ${et}`, log);
      if (!parsed.ok) {
        warn(`mythra client: skipping unreadable upsert of ${et} ${id}`, parsed.issues);
        return null;
      }
      return { op: "upsert", type: et, id: entityIdOfRef(et, id), value: parsed.value } as const;
    }
    case "text": {
      const p = TextOp.safeParse(raw);
      if (p.success) return { op: "text", itemId: p.data.itemId, append: p.data.append } as const;
      break;
    }
    case "output": {
      const p = OutputOp.safeParse(raw);
      if (p.success) {
        const { outputId, offset, data } = p.data;
        return { op: "output", outputId, offset, data } as const;
      }
      break;
    }
    default:
      log.warnOnce(
        `op-kind|${String(o.op)}`,
        `mythra client: skipping unknown delta op ${JSON.stringify(o.op)}`,
      );
      return null;
  }
  warn("mythra client: skipping malformed delta op", raw);
  return null;
}
