// Sub-agent `/mcp` tools: inputs, results and errors (subagents.md §2.3). Agent-facing wire values
// are snake_case and use the agent permission names; helpers below map them to the client protocol's
// camelCase values. The JSON Schema each tool advertises is generated from these inputs.
import { z } from "zod";
import type { ChildTaskStatus } from "../entities/children.ts";
import { AccessLevel, type Billing, ProviderId } from "../primitives.ts";
import { ChildRequestView, RequestAnswerInput, RequestAnswerResult } from "./requests.ts";

// ── shared values ────────────────────────────────────────────────────────────

export const McpAccess = z.enum(["read-only", "ask", "auto-edits", "full"]);
export type McpAccess = z.infer<typeof McpAccess>;

/** `cloud` is not in subagents.md's list; it is kept so the mapping from `Billing` is lossless. */
export const McpBillingSource = z.enum(["subscription", "api_key", "cloud", "unknown"]);

export const McpTaskStatus = z.enum([
  "awaiting_launch_approval",
  "queued",
  "starting",
  "running",
  "waiting_children",
  "blocked",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "launch_denied",
]);
export type McpTaskStatus = z.infer<typeof McpTaskStatus>;

const ClientRequestId = z.string().max(256).describe("Reuse to retry the same call.");

const McpBilling = z.object({ source: McpBillingSource, label: z.string() });

// ── mythra_delegate_targets (read) ───────────────────────────────────────────

export const DelegateTargetsInput = z.strictObject({
  search: z.string().max(200).optional().describe("Match model ids and labels."),
  refresh: z.boolean().optional().describe("Re-probe model catalogs."),
});

export const DelegateTargetsResult = z.object({
  providers: z.array(
    z.object({
      providerId: ProviderId,
      kind: ProviderId,
      displayName: z.string(),
      available: z.boolean(),
      unavailableReason: z.string().nullable(),
      billing: McpBilling,
      permissionModes: z.array(McpAccess),
      /** At most 8 per provider unless `search` is given. */
      models: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          default: z.boolean().optional(),
          efforts: z.array(z.string()).optional(),
          priceHint: z.string().optional(),
        }),
      ),
    }),
  ),
  limits: z.object({
    depth: z.int().min(0),
    maxDepth: z.int().min(0),
    /** Your sub-agents at work now, and the most at once; null is no limit. More of them wait. */
    activeChildren: z.int().min(0),
    maxActiveChildren: z.int().min(0).nullable(),
    queuedChildren: z.int().min(0),
    /** The same for every thread on this computer. */
    activeOnMachine: z.int().min(0),
    maxOnMachine: z.int().min(0).nullable(),
    launchesThisRun: z.int().min(0),
    maxLaunchesPerRun: z.int().min(0),
  }),
  yourCeiling: McpAccess,
});

// ── mythra_delegate (mutate) ─────────────────────────────────────────────────

export const DelegateInput = z.strictObject({
  task: z
    .string()
    .min(1)
    .max(120_000)
    .describe("Complete brief. The child sees only this. No secrets."),
  title: z.string().max(120).optional(),
  role: z.enum(["implementation", "research", "review", "test", "general"]).optional(),
  target: z
    .strictObject({
      providerId: z.string().optional().describe("From mythra_delegate_targets. Default: yours."),
      model: z
        .string()
        .optional()
        .describe("Default: yours, or the provider's default if it's another provider."),
      effort: z.string().optional(),
    })
    .optional(),
  isolation: z
    .enum(["shared", "worktree"])
    .default("shared")
    .describe("'worktree': own checkout from the parent's current snapshot."),
  base: z
    .enum(["snapshot", "head"])
    .default("snapshot")
    .describe("Worktree only. 'snapshot' includes the parent's uncommitted edits."),
  access: z
    .enum(["inherit", "read-only", "ask", "auto-edits", "full"])
    .default("inherit")
    .describe("Never above yours. 'read-only' for reviewers."),
  mode: z
    .enum(["async", "wait"])
    .default("async")
    .describe("'wait' only if this turn needs the result now."),
  waitMs: z.int().min(1).max(45_000).default(30_000),
  clientRequestId: ClientRequestId.optional(),
});

export const McpReport = z.object({
  summary: z.string(),
  verified: z.array(z.string()),
  notVerified: z.array(z.string()).optional(),
  risks: z.array(z.string()),
  followUps: z.array(z.string()),
});

export const TaskResult = z.object({
  /** At most 16 KB in a tool result; `truncated` means mythra_thread_read has the rest. */
  summary: z.string(),
  source: z.enum(["report", "last_message", "failure"]),
  report: McpReport.optional(),
  receiptId: z.string().optional(),
  truncated: z.boolean(),
  chars: z.int().min(0),
});

export const TaskView = z.object({
  taskId: z.string().startsWith("dlg_"),
  childThreadId: z.string().startsWith("thr_"),
  link: z.string().startsWith("mythra://thread/"),
  title: z.string(),
  role: z.enum(["implementation", "research", "review", "test", "general"]),
  status: McpTaskStatus,
  target: z.object({
    providerId: ProviderId,
    model: z.string(),
    executedModel: z.string().optional(),
  }),
  isolation: z.enum(["shared", "worktree"]),
  checkoutPath: z.string(),
  baseSnapshot: z.string().nullable().optional(),
  access: McpAccess,
  billing: McpBilling,
  pending: z.object({
    question: z.boolean(),
    approval: z.boolean(),
    /** The child's open requests, for you to answer with mythra_request_answer (decisions/0006). */
    requests: z.array(ChildRequestView).optional(),
  }),
  /** Why it hasn't started: as many as `most` sub-agents of the thread, or in all, are at work. */
  waitsFor: z.object({ limit: z.enum(["thread", "machine"]), most: z.int().min(1) }).optional(),
  result: TaskResult.nullable(),
  waitTimedOut: z.boolean(),
  next: z.string(),
});
export type TaskView = z.infer<typeof TaskView>;

// ── mythra_task_status (read; acknowledges) ──────────────────────────────────

export const TaskStatusInput = z.strictObject({
  taskId: z.string(),
  waitMs: z
    .int()
    .min(0)
    .max(45_000)
    .default(0)
    .describe("Block until terminal, a question/approval, or the timeout."),
});

// ── mythra_task_cancel (mutate-child) ────────────────────────────────────────

export const TaskCancelInput = z.strictObject({
  taskId: z.string(),
  reason: z.string().max(2000).optional(),
  clientRequestId: ClientRequestId.optional(),
});

/** `launch_denied` covers cancelling a launch still awaiting approval (lifecycle.md C8). */
export const TaskCancelResult = z.object({
  taskId: z.string(),
  status: z.enum([
    "cancel_requested",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
    "launch_denied",
  ]),
});

// ── mythra_thread_send (mutate-child) ────────────────────────────────────────

export const ThreadSendInput = z.strictObject({
  threadId: z.string(),
  message: z.string().min(1).max(120_000),
  mode: z
    .enum(["auto", "queue", "steer"])
    .default("auto")
    .describe("auto: start if idle, steer if running and steerable, else queue."),
  clientRequestId: ClientRequestId.optional(),
});

export const ThreadSendResult = z.object({
  threadId: z.string(),
  runId: z.string(),
  /** Set when the send started a follow-up task on a finished child. */
  taskId: z.string().optional(),
  delivery: z.enum(["started", "queued", "steered"]),
  steerRead: z.boolean().optional(),
  /** It starts later: other sub-agents are at work. */
  next: z.string().optional(),
});

// ── mythra_thread_read (read; acknowledges) ──────────────────────────────────

export const ThreadReadInput = z.strictObject({
  threadId: z.string().describe("Its ID, or its mythra://thread/ link."),
  view: z.enum(["messages", "activity"]).default("messages"),
  before: z.int().min(0).optional(),
  after: z.int().min(-1).optional(),
  limit: z.int().min(1).max(50).default(10),
  maxCharsPerItem: z.int().min(100).max(20_000).default(500),
  itemId: z.string().optional(),
  textOffset: z.int().min(0).optional(),
});

/** Each response is capped at 30 KB. */
export const ThreadReadResult = z.object({
  thread: z.object({
    id: z.string(),
    title: z.string(),
    status: z.string(),
    providerId: ProviderId,
    model: z.string(),
    parentThreadId: z.string().nullable(),
    depth: z.int().min(0),
    archived: z.boolean().optional(),
  }),
  items: z.array(
    z.object({
      position: z.int().min(0),
      itemId: z.string(),
      role: z.string(),
      type: z.string(),
      text: z.string(),
      truncated: z.boolean(),
      nextTextOffset: z.int().min(0).optional(),
    }),
  ),
  nextPosition: z.int().nullable(),
  earlierPosition: z.int().nullable(),
  hasMore: z.boolean(),
});

// ── errors ───────────────────────────────────────────────────────────────────

export const McpErrorCode = z.enum([
  "parent_not_active",
  "target_unavailable",
  "billing_ambiguous",
  "access_escalation_denied",
  "access_unsupported",
  "depth_limit",
  "run_launch_limit",
  "idempotency_conflict",
  "isolation_unavailable",
  "outside_ceiling",
  "outside_subtree",
  "spending_limit",
  "disk_budget",
  "disk_full",
  /** The project's follow-up policy doesn't let agents launch threads (followups.md §2). */
  "launch_disabled",
  /** The launching thread already has the most open follow-ups the project allows. */
  "followup_limit",
  /** mythra_show: an item or this turn's visuals are over a size or count limit (VISUAL_LIMITS). */
  "visual_limit",
  /** mythra_show: the image path resolves outside the working folder and the attachment store. */
  "path_outside",
  /** No such task, thread or Run session for this caller. */
  "not_found",
  /** The target can't take this now (e.g. a steer to an idle thread). */
  "invalid_state",
  /** The provider or engine build doesn't offer this. */
  "unsupported",
  /** Refused by an engine rule not listed above; `message` says which. */
  "refused",
  "internal",
]);
export type McpErrorCode = z.infer<typeof McpErrorCode>;

/** The body of a tool result with `isError: true`. */
export const McpToolError = z.object({
  code: McpErrorCode,
  message: z.string(),
  next: z.string().optional(),
});
export type McpToolError = z.infer<typeof McpToolError>;

// ── tools ────────────────────────────────────────────────────────────────────

export const DELEGATION_TOOLS = {
  mythra_delegate_targets: {
    access: "read",
    input: DelegateTargetsInput,
    result: DelegateTargetsResult,
  },
  mythra_delegate: { access: "mutate", input: DelegateInput, result: TaskView },
  mythra_task_status: { access: "read", input: TaskStatusInput, result: TaskView },
  mythra_task_cancel: { access: "mutate-child", input: TaskCancelInput, result: TaskCancelResult },
  mythra_thread_send: { access: "mutate-child", input: ThreadSendInput, result: ThreadSendResult },
  mythra_thread_read: { access: "read", input: ThreadReadInput, result: ThreadReadResult },
  mythra_request_answer: {
    access: "mutate-child",
    input: RequestAnswerInput,
    result: RequestAnswerResult,
  },
} as const;
export type DelegationToolName = keyof typeof DELEGATION_TOOLS;

// ── mapping to the client protocol ───────────────────────────────────────────

const ACCESS_TO_MCP = {
  readOnly: "read-only",
  ask: "ask",
  autoEdit: "auto-edits",
  full: "full",
} as const satisfies Record<AccessLevel, McpAccess>;

export function accessToMcp(level: AccessLevel): McpAccess {
  return ACCESS_TO_MCP[level];
}

export function accessFromMcp(access: McpAccess): AccessLevel {
  const found = (Object.keys(ACCESS_TO_MCP) as AccessLevel[]).find(
    (k) => ACCESS_TO_MCP[k] === access,
  );
  return AccessLevel.parse(found);
}

export function billingToMcp(billing: Billing): z.infer<typeof McpBillingSource> {
  return billing === "apiKey" ? "api_key" : billing;
}

/** camelCase ↔ snake_case, as protocol.md §5.7 says (`awaitingLaunchApproval` ↔ `awaiting_launch_approval`). */
export function childStatusToMcp(status: ChildTaskStatus): McpTaskStatus {
  return McpTaskStatus.parse(status.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
}

// ── parsed inputs (defaults applied) ─────────────────────────────────────────

export type DelegateArgs = z.output<typeof DelegateInput>;
export type DelegateTargetsArgs = z.output<typeof DelegateTargetsInput>;
export type DelegateTargets = z.infer<typeof DelegateTargetsResult>;
export type TaskStatusArgs = z.output<typeof TaskStatusInput>;
export type TaskCancelArgs = z.output<typeof TaskCancelInput>;
export type TaskCancelOutcome = z.infer<typeof TaskCancelResult>;
export type ThreadSendArgs = z.output<typeof ThreadSendInput>;
export type ThreadSendOutcome = z.infer<typeof ThreadSendResult>;
export type ThreadReadArgs = z.output<typeof ThreadReadInput>;
export type ThreadReadOutcome = z.infer<typeof ThreadReadResult>;
