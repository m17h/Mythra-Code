// Run config, Run find, Run sessions, terminals and outputs (protocol.md §5.8, lifecycle.md §7).
import { z } from "zod";
import {
  CheckoutId,
  OutputId,
  ProjectId,
  RunCommandId,
  RunFindId,
  RunSessionId,
  TerminalId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Billing, Count, Iso, ProviderId, Rev } from "../primitives.ts";

const OneLine = z
  .string()
  .trim()
  .min(1)
  .max(4_000)
  .refine((s) => !/[\r\n]/.test(s), "must be one line");

/** What makes up one command of the Run button, from the user or an agent. */
export const RunCommandDraft = z.object({
  /** What the menu calls it: "Dev server", "Tests". Unique in its project, whatever the case. */
  name: z.string().trim().min(1).max(60),
  run: OneLine,
  /** Runs first, every time; if it fails, `run` doesn't start. */
  beforeEachRun: OneLine.nullable(),
  /** Relative to the checkout. */
  cwd: z.string().max(1_000).optional(),
  /** The page to open while it runs; without one, the first local address it prints. */
  url: z
    .url({ protocol: /^https?$/ })
    .max(2_000)
    .optional(),
});
export type RunCommandDraft = z.infer<typeof RunCommandDraft>;

export const RunCommand = RunCommandDraft.extend({ id: RunCommandId });
export type RunCommand = z.infer<typeof RunCommand>;

export const MAX_RUN_COMMANDS = 20;

/** A project's Run button. The first command is the one Run starts. */
export const RunConfig = z.object({
  projectId: ProjectId,
  commands: z.array(RunCommand),
  updatedAt: Iso.optional(),
});
export type RunConfig = z.infer<typeof RunConfig>;

export const RunFind = z.object({
  id: RunFindId,
  projectId: ProjectId,
  provider: ProviderId,
  model: z.string(),
  billing: Billing,
  status: z.enum(["finding", "suggested", "failed", "dismissed"]),
  suggestion: z
    .object({
      run: z.string(),
      beforeEachRun: z.string().nullable(),
      cwd: z.string().optional(),
      reason: z.string(),
      confidence: z.enum(["low", "medium", "high"]),
    })
    .optional(),
  error: z.string().optional(),
  createdAt: Iso,
});
export type RunFind = z.infer<typeof RunFind>;

export const DetectedLink = z.object({
  kind: z.enum(["url", "file"]),
  text: z.string(),
  /** A URL, or an absolute path. */
  target: z.string(),
  line: z.int().positive().optional(),
  column: z.int().positive().optional(),
  offset: Count,
});
export type DetectedLink = z.infer<typeof DetectedLink>;

export const RunSession = z.object({
  id: RunSessionId,
  rev: Rev,
  checkoutId: CheckoutId,
  threadId: ThreadId,
  startedBy: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("user"), principal: z.string() }),
    z.object({ kind: z.literal("agent"), turnId: TurnId }),
  ]),
  /** The saved command it runs, by the name it had then. */
  commandId: RunCommandId.optional(),
  name: z.string().optional(),
  /** The page it serves: the command's own, else the first local address it printed. */
  url: z.string().optional(),
  command: z.string(),
  beforeEachRun: z.string().nullable(),
  cwd: z.string(),
  status: z.enum([
    "awaitingApproval",
    "preparing",
    "running",
    "stopping",
    "exited",
    "failed",
    "lost",
  ]),
  failedPhase: z.enum(["setup", "spawn"]).optional(),
  exitCode: z.int().optional(),
  /** Someone stopped it: its exit code says nothing about the command. */
  stopped: z.boolean().optional(),
  pid: z.int().positive().optional(),
  outputId: OutputId,
  /** Most recent 50 detected. */
  links: z.array(DetectedLink).max(50),
  startedAt: Iso.optional(),
  endedAt: Iso.optional(),
});
export type RunSession = z.infer<typeof RunSession>;

export const TerminalSession = z.object({
  id: TerminalId,
  threadId: ThreadId,
  checkoutId: CheckoutId.nullable(),
  cwd: z.string(),
  shell: z.string(),
  cols: z.int().positive(),
  rows: z.int().positive(),
  status: z.enum(["opening", "open", "exited", "closed"]),
  exitCode: z.int().optional(),
  outputId: OutputId,
});
export type TerminalSession = z.infer<typeof TerminalSession>;

export const OutputInfo = z.object({
  id: OutputId,
  source: z.object({
    kind: z.enum(["runSession", "terminal", "checkRun", "tool"]),
    id: z.string(),
  }),
  size: Count,
  /** Oldest retained offset. */
  retainedFrom: Count,
  ended: z.boolean(),
});
export type OutputInfo = z.infer<typeof OutputInfo>;
