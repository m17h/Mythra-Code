// Subscription topics: refs, snapshots and the entity types each topic's deltas may carry
// (protocol.md §3.4).
import { z } from "zod";
import {
  Budget,
  CheckDefinition,
  Checkout,
  CheckRun,
  ChildTask,
  Criterion,
  CriterionEvaluation,
  DeskEntry,
  DiskUsage,
  Draft,
  EngineStatus,
  Finding,
  FinishedWork,
  FollowUp,
  GitHubStatus,
  Item,
  OutputInfo,
  ProgramUpdates,
  Project,
  ProviderCredits,
  ProviderInfo,
  ProviderLimit,
  QueueEntry,
  Receipt,
  RelayStatus,
  Request,
  ReviewRun,
  RunConfig,
  RunFind,
  RunSession,
  Settings,
  Task,
  TerminalSession,
  Thread,
  ThreadLaunch,
  Turn,
  UsageHistoryStatus,
  UsageSummary,
} from "./entities/index.ts";
import { OutputId, ProjectId, TaskId, ThreadId } from "./ids.ts";
import { Count, type EntityType, type Tag } from "./primitives.ts";

export const ThreadSnapshot = z.object({
  thread: Thread,
  /** Non-terminal turns, the last 20 terminal ones, and those of `items` (newest first, to 1 MiB). */
  turns: z.array(Turn),
  /** Ordered. */
  queue: z.array(QueueEntry),
  /** State open | claimed. */
  requests: z.array(Request),
  /** Last 100 by seq; `thread.items` pages the rest. */
  items: z.array(Item).max(100),
  itemsHasMore: z.boolean(),
  draft: Draft.nullable(),
  checkout: Checkout.nullable(),
  latestReceipt: Receipt.nullable(),
  /** For latestReceipt + running. */
  checkRuns: z.array(CheckRun),
  /** Children launched from this thread. */
  children: z.array(ChildTask),
  /** Set when this thread is a child. */
  parent: ChildTask.nullable(),
  /** Follow-ups this thread owns, then those watching it (followups.md); open ones + the last 20. */
  followUps: z.array(FollowUp),
  /** Threads this thread launched (`mythra_thread_launch`). */
  launches: z.array(ThreadLaunch),
  /** Set when an agent launched this thread. */
  launchedBy: ThreadLaunch.nullable(),
  /** For this thread's checkout: active + last ended. */
  runSessions: z.array(RunSession),
  /** Open ones for this thread. */
  terminals: z.array(TerminalSession),
});
export type ThreadSnapshot = z.infer<typeof ThreadSnapshot>;

export const DeltaOpKind = z.enum(["upsert", "remove", "text", "output"]);
export type DeltaOpKind = z.infer<typeof DeltaOpKind>;

const ENTITY_OPS = ["upsert", "remove"] as const satisfies readonly DeltaOpKind[];

interface TopicSpec {
  ref: z.ZodObject;
  snapshot: z.ZodType;
  entityTypes: readonly EntityType[];
  ops: readonly DeltaOpKind[];
  tag: Tag;
}

const ref = <T extends string, S extends z.ZodRawShape = Record<never, never>>(
  topic: T,
  shape?: S,
) => z.object({ topic: z.literal(topic), ...(shape ?? ({} as S)) });

export const TOPICS = {
  engine: {
    ref: ref("engine"),
    snapshot: z.object({ engine: EngineStatus }),
    entityTypes: ["engine"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  providers: {
    ref: ref("providers"),
    snapshot: z.object({ providers: z.array(ProviderInfo) }),
    entityTypes: ["provider"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  projects: {
    ref: ref("projects"),
    snapshot: z.object({ projects: z.array(Project) }),
    entityTypes: ["project"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  project: {
    ref: ref("project", { projectId: ProjectId }),
    snapshot: z.object({
      project: Project,
      checks: z.array(CheckDefinition),
      checkouts: z.array(Checkout),
      runConfig: RunConfig,
      runFind: RunFind.nullable(),
    }),
    entityTypes: ["project", "checkDefinition", "checkout", "runConfig", "runFind"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  desk: {
    ref: ref("desk"),
    snapshot: z.object({
      /** All four buckets, ordered. */
      entries: z.array(DeskEntry),
      /**
       * What ended lately, oldest first, so a client that reconnects misses none of it. Absent from
       * engines before the release candidate.
       */
      finished: z.array(FinishedWork).optional(),
    }),
    entityTypes: ["deskEntry", "finishedWork"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  task: {
    ref: ref("task", { taskId: TaskId }),
    snapshot: z.object({
      task: Task,
      criteria: z.array(Criterion),
      evaluations: z.array(CriterionEvaluation),
      threads: z.array(Thread),
      /** Latest per thread. */
      receipts: z.array(Receipt),
      /** Referenced by those receipts. */
      checkRuns: z.array(CheckRun),
      /** Every finding on those threads, oldest first; absent from engines before M4.5. */
      findings: z.array(Finding).optional(),
      /** Their second opinions, oldest first; absent from engines before M4.7. */
      reviewRuns: z.array(ReviewRun).optional(),
    }),
    entityTypes: [
      "task",
      "criterion",
      "criterionEvaluation",
      "thread",
      "receipt",
      "checkRun",
      "finding",
      "reviewRun",
    ],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  thread: {
    ref: ref("thread", { threadId: ThreadId }),
    snapshot: ThreadSnapshot,
    entityTypes: [
      "thread",
      "turn",
      "queueEntry",
      "request",
      "item",
      "draft",
      "receipt",
      "checkRun",
      "childTask",
      "followUp",
      "threadLaunch",
      "runSession",
      "terminal",
      "checkout",
    ],
    ops: ["upsert", "remove", "text"],
    tag: "A1",
  },
  output: {
    ref: ref("output", { outputId: OutputId }),
    /** The last 256 KiB; `output.read` pages the rest. */
    snapshot: z.object({ output: OutputInfo, tail: z.string(), tailOffset: Count }),
    /** Upserted once, when the source ends. */
    entityTypes: ["runSession", "terminal", "checkRun"],
    ops: ["output", "upsert"],
    tag: "A1",
  },
  usage: {
    ref: ref("usage"),
    snapshot: z.object({
      summary: UsageSummary,
      budgets: z.array(Budget),
      limits: z.array(ProviderLimit),
      /** Absent from engines before M3.34. */
      credits: z.array(ProviderCredits).optional(),
      /** The usage-history scan; absent from engines before M3.35 or without `usageHistory`. */
      history: UsageHistoryStatus.optional(),
    }),
    entityTypes: [
      "usageSummary",
      "budget",
      "providerLimit",
      "providerCredits",
      "usageHistoryStatus",
    ],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  /**
   * Every sub-agent at work, across all threads, for the Agents panel and its count (M3.12):
   * non-terminal child tasks, plus the finished ones from a busy parent's latest launching turn,
   * with their parent and child threads. Read-only.
   */
  agents: {
    ref: ref("agents"),
    snapshot: z.object({ children: z.array(ChildTask), threads: z.array(Thread) }),
    entityTypes: ["childTask", "thread"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  settings: {
    ref: ref("settings"),
    snapshot: z.object({ settings: Settings }),
    entityTypes: ["settings"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  relay: {
    ref: ref("relay"),
    snapshot: z.object({ status: RelayStatus }),
    entityTypes: ["relayStatus"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  /** [M4.6] What Mythra's folders take. While it's open, the engine keeps the sizes up to date. */
  disk: {
    ref: ref("disk"),
    snapshot: z.object({ usage: DiskUsage }),
    entityTypes: ["diskUsage"],
    ops: ENTITY_OPS,
    tag: "M4",
  },
  /** Mythra's sign-in to GitHub. Opening it checks, now and then, that GitHub still takes it. */
  github: {
    ref: ref("github"),
    snapshot: z.object({ status: GitHubStatus }),
    entityTypes: ["githubStatus"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
  /** The providers' programs and their updates. Opening it looks for newer ones, once an hour. */
  updates: {
    ref: ref("updates"),
    snapshot: z.object({ updates: ProgramUpdates }),
    entityTypes: ["programUpdates"],
    ops: ENTITY_OPS,
    tag: "A1",
  },
} as const satisfies Record<string, TopicSpec>;

export type TopicName = keyof typeof TOPICS;
export const TOPIC_NAMES = Object.keys(TOPICS) as TopicName[];

export const TopicRef = z.discriminatedUnion("topic", [
  TOPICS.engine.ref,
  TOPICS.providers.ref,
  TOPICS.projects.ref,
  TOPICS.project.ref,
  TOPICS.desk.ref,
  TOPICS.task.ref,
  TOPICS.thread.ref,
  TOPICS.output.ref,
  TOPICS.usage.ref,
  TOPICS.agents.ref,
  TOPICS.settings.ref,
  TOPICS.relay.ref,
  TOPICS.disk.ref,
  TOPICS.github.ref,
  TOPICS.updates.ref,
]);
export type TopicRef = z.infer<typeof TopicRef>;

/** Any topic's snapshot. Which one is known from the subscription's topic, not from the shape. */
export const TopicSnapshot = z.union([
  TOPICS.engine.snapshot,
  TOPICS.providers.snapshot,
  TOPICS.projects.snapshot,
  TOPICS.project.snapshot,
  TOPICS.desk.snapshot,
  TOPICS.task.snapshot,
  TOPICS.thread.snapshot,
  TOPICS.output.snapshot,
  TOPICS.usage.snapshot,
  TOPICS.agents.snapshot,
  TOPICS.settings.snapshot,
  TOPICS.relay.snapshot,
  TOPICS.disk.snapshot,
  TOPICS.github.snapshot,
  TOPICS.updates.snapshot,
]);
export type TopicSnapshot = z.infer<typeof TopicSnapshot>;

export type SnapshotOf<T extends TopicName> = z.infer<(typeof TOPICS)[T]["snapshot"]>;
export type TopicRefOf<T extends TopicName> = z.infer<(typeof TOPICS)[T]["ref"]>;

export function snapshotSchemaFor<T extends TopicName>(topic: T): (typeof TOPICS)[T]["snapshot"] {
  return TOPICS[topic].snapshot;
}
