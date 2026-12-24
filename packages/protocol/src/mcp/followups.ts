// Launched threads and follow-ups over `/mcp` (followups.md §2, PLAN M3.19): inputs, results and
// the JSON Schema each tool advertises, generated from these inputs. Agent-facing values are
// snake_case, like the delegation tools.
import { z } from "zod";
import type { FollowUpWhen } from "../entities/project-config.ts";
import { ProviderId } from "../primitives.ts";
import { McpAccess, McpBillingSource } from "./delegation.ts";

const ClientRequestId = z.string().max(256).describe("Reuse to retry the same call.");

/** The conditions an agent can ask for (followups.md §4.1; `checks_passed`: §4.3). */
export const McpFollowUpWhen = z.enum(["finished", "after_delay", "checks_passed"]);
export type McpFollowUpWhen = z.infer<typeof McpFollowUpWhen>;

export const McpFollowUpStatus = z.enum(["waiting", "fired", "done", "cancelled"]);

const DelayMinutes = z
  .int()
  .min(1)
  .max(24 * 60)
  .describe("after_delay only. Default: the project's follow-up delay.");

const Note = z
  .string()
  .max(2000)
  .describe("What you'll check when it fires; it's repeated back to you then.");

// ── views ────────────────────────────────────────────────────────────────────

export const FollowUpView = z.object({
  followUpId: z.string().startsWith("fup_"),
  threadId: z.string().startsWith("thr_"),
  link: z.string().startsWith("mythra://thread/"),
  threadTitle: z.string(),
  when: McpFollowUpWhen,
  dueAt: z.string().nullable(),
  note: z.string().nullable(),
  status: McpFollowUpStatus,
  firedAt: z.string().nullable(),
  /** The watched thread when it fired. */
  outcome: z
    .object({
      threadStatus: z.string(),
      lastRunStatus: z.string().nullable(),
      summary: z.string(),
      source: z.enum(["report", "last_message", "failure", "none"]),
      truncated: z.boolean(),
    })
    .nullable(),
  next: z.string(),
});
export type FollowUpView = z.infer<typeof FollowUpView>;

export const LaunchView = z.object({
  launchId: z.string().startsWith("lch_"),
  threadId: z.string().startsWith("thr_"),
  link: z.string().startsWith("mythra://thread/"),
  title: z.string(),
  target: z.object({ providerId: ProviderId, model: z.string() }),
  /** "folder": a chat, in a private folder of its own. */
  isolation: z.enum(["shared", "worktree", "folder"]),
  checkoutPath: z.string(),
  access: McpAccess,
  billing: z.object({ source: McpBillingSource, label: z.string() }),
  followUp: FollowUpView.nullable(),
  /** Anything the engine changed from what was asked (a fallback), in plain words. */
  notes: z.array(z.string()),
  next: z.string(),
});
export type LaunchView = z.infer<typeof LaunchView>;

// ── mythra_thread_launch (mutate) ────────────────────────────────────────────

export const ThreadLaunchInput = z.strictObject({
  brief: z
    .string()
    .min(1)
    .max(120_000)
    .describe("Complete brief. The new thread sees only this; the user can read and continue it."),
  title: z.string().max(120).optional(),
  where: z
    .enum(["project", "chat"])
    .optional()
    .describe(
      "'chat' only if the user asks for a chat: it has no project. Default: like this thread.",
    ),
  target: z
    .strictObject({
      providerId: z.string().optional().describe("From mythra_delegate_targets. Default: yours."),
      model: z.string().optional().describe("Default: the provider's default."),
      effort: z.string().optional(),
    })
    .optional(),
  isolation: z
    .enum(["shared", "worktree"])
    .optional()
    .describe("Default: 'worktree' in a Git project, else 'shared' (it waits for your checkout)."),
  base: z
    .enum(["snapshot", "head"])
    .default("snapshot")
    .describe("Worktree only. 'snapshot' includes your uncommitted edits."),
  access: z
    .enum(["inherit", "read-only", "ask", "auto-edits", "full"])
    .default("inherit")
    .describe("Never above yours."),
  followUp: z
    .strictObject({
      when: z.enum([...McpFollowUpWhen.options, "none"]),
      delayMinutes: DelayMinutes.optional(),
      note: Note.optional(),
    })
    .optional()
    .describe("When Mythra wakes you about this thread. Default: the project's follow-up policy."),
  clientRequestId: ClientRequestId.optional(),
});

// ── mythra_followup_create (mutate) ──────────────────────────────────────────

export const FollowUpCreateInput = z.strictObject({
  threadId: z.string().describe("A thread you launched."),
  when: McpFollowUpWhen,
  delayMinutes: DelayMinutes.optional(),
  note: Note.optional(),
  clientRequestId: ClientRequestId.optional(),
});

// ── mythra_followup_list (read) ──────────────────────────────────────────────

export const FollowUpListInput = z.strictObject({
  status: z.enum(["open", "all"]).default("open").describe("'open': waiting or fired."),
});

export const FollowUpListResult = z.object({
  followUps: z.array(FollowUpView),
  limits: z.object({
    open: z.int().min(0),
    maxOpen: z.int().min(0),
    agentsMayLaunch: z.boolean(),
  }),
});

// ── mythra_followup_cancel (mutate) ──────────────────────────────────────────

export const FollowUpCancelInput = z.strictObject({
  followUpId: z.string(),
  reason: z.string().max(2000).optional(),
});

export const FollowUpCancelResult = z.object({
  followUpId: z.string(),
  status: McpFollowUpStatus,
});

// ── tools ────────────────────────────────────────────────────────────────────

export const FOLLOWUP_TOOLS = {
  mythra_thread_launch: { access: "mutate", input: ThreadLaunchInput, result: LaunchView },
  mythra_followup_create: { access: "mutate", input: FollowUpCreateInput, result: FollowUpView },
  mythra_followup_list: { access: "read", input: FollowUpListInput, result: FollowUpListResult },
  mythra_followup_cancel: {
    access: "mutate",
    input: FollowUpCancelInput,
    result: FollowUpCancelResult,
  },
} as const;

// ── mapping to the client protocol ───────────────────────────────────────────

const WHEN_TO_MCP = {
  finished: "finished",
  afterDelay: "after_delay",
  checksPassed: "checks_passed",
} as const satisfies Record<FollowUpWhen, McpFollowUpWhen>;

export function followUpWhenToMcp(when: FollowUpWhen): McpFollowUpWhen {
  return WHEN_TO_MCP[when];
}

export function followUpWhenFromMcp(when: McpFollowUpWhen): FollowUpWhen {
  const found = (Object.keys(WHEN_TO_MCP) as FollowUpWhen[]).find((k) => WHEN_TO_MCP[k] === when);
  if (!found) throw new Error(`unknown follow-up condition ${when}`);
  return found;
}

// ── parsed inputs (defaults applied) ─────────────────────────────────────────

export type ThreadLaunchArgs = z.output<typeof ThreadLaunchInput>;
export type FollowUpCreateArgs = z.output<typeof FollowUpCreateInput>;
export type FollowUpListArgs = z.output<typeof FollowUpListInput>;
export type FollowUpListOutcome = z.infer<typeof FollowUpListResult>;
export type FollowUpCancelArgs = z.output<typeof FollowUpCancelInput>;
export type FollowUpCancelOutcome = z.infer<typeof FollowUpCancelResult>;
