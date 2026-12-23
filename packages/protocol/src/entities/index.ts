// Entity schemas, and the registry that types `upsert` delta values by `ref.type` (protocol.md §3.2).
import type { z } from "zod";
import type { EntityType } from "../primitives.ts";
import { ChildTask } from "./children.ts";
import { DeskEntry, FinishedWork, RelayStatus } from "./desk.ts";
import { DiskUsage } from "./disk.ts";
import { EngineStatus, ProviderInfo, Settings } from "./engine.ts";
import { Finding } from "./findings.ts";
import { FollowUp, ThreadLaunch } from "./follow-ups.ts";
import { GitHubStatus } from "./github.ts";
import { ProgramUpdates } from "./program-updates.ts";
import { CheckDefinition, Checkout, CheckRun, Project } from "./projects.ts";
import { Receipt } from "./receipts.ts";
import { Draft, Item, Request } from "./requests.ts";
import { ReviewRun } from "./reviews.ts";
import { RunConfig, RunFind, RunSession, TerminalSession } from "./run.ts";
import { Criterion, CriterionEvaluation, Task } from "./tasks.ts";
import { QueueEntry, Thread, Turn } from "./threads.ts";
import { Budget, ProviderCredits, ProviderLimit, UsageSummary } from "./usage.ts";
import { UsageHistoryStatus } from "./usage-history.ts";

export * from "./accounts.ts";
export * from "./agent-context.ts";
export * from "./children.ts";
export * from "./desk.ts";
export * from "./disk.ts";
export * from "./engine.ts";
export * from "./files.ts";
export * from "./findings.ts";
export * from "./follow-ups.ts";
export * from "./github.ts";
export * from "./land.ts";
export * from "./message-search.ts";
export * from "./plans.ts";
export * from "./program-updates.ts";
export * from "./project-config.ts";
export * from "./projects.ts";
export * from "./receipts.ts";
export * from "./requests.ts";
export * from "./reviews.ts";
export * from "./run.ts";
export * from "./tasks.ts";
export * from "./threads.ts";
export * from "./undo.ts";
export * from "./usage.ts";
export * from "./usage-history.ts";
export * from "./visuals.ts";

/**
 * The full entity carried by `{op:"upsert", ref:{type}}`. `ref.id` is the entity's own `id`, except for
 * entities without one (see NOTES.md): `engine` → hostId, `runConfig` → projectId, `draft` → threadId,
 * `providerLimit` → `<provider>:<window>` (`<provider>@<account>:<window>` for an extra sign-in),
 * and the singletons `settings`, `usageSummary`, `relayStatus`, `usageHistoryStatus`, `diskUsage`,
 * `githubStatus`, `programUpdates` → hostId.
 */
export const ENTITY_SCHEMAS = {
  engine: EngineStatus,
  provider: ProviderInfo,
  project: Project,
  checkDefinition: CheckDefinition,
  checkout: Checkout,
  task: Task,
  criterion: Criterion,
  criterionEvaluation: CriterionEvaluation,
  finding: Finding,
  thread: Thread,
  turn: Turn,
  queueEntry: QueueEntry,
  request: Request,
  item: Item,
  draft: Draft,
  receipt: Receipt,
  checkRun: CheckRun,
  reviewRun: ReviewRun,
  childTask: ChildTask,
  followUp: FollowUp,
  threadLaunch: ThreadLaunch,
  runConfig: RunConfig,
  runFind: RunFind,
  runSession: RunSession,
  terminal: TerminalSession,
  deskEntry: DeskEntry,
  finishedWork: FinishedWork,
  usageSummary: UsageSummary,
  budget: Budget,
  providerLimit: ProviderLimit,
  /** Id: the provider. */
  providerCredits: ProviderCredits,
  /** Singleton. */
  usageHistoryStatus: UsageHistoryStatus,
  settings: Settings,
  relayStatus: RelayStatus,
  /** Singleton. */
  diskUsage: DiskUsage,
  /** Singleton. */
  githubStatus: GitHubStatus,
  /** Singleton. */
  programUpdates: ProgramUpdates,
} as const satisfies Record<EntityType, z.ZodType>;

export type EntityMap = { [K in EntityType]: z.infer<(typeof ENTITY_SCHEMAS)[K]> };
