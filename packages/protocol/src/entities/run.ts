// Run config, Run find, Run sessions, terminals and outputs (protocol.md §5.8, lifecycle.md §7).
import { z } from "zod";
import {
  CheckoutId,
  OutputId,
  ProjectId,
  RunFindId,
  RunSessionId,
  TerminalId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Billing, Count, Iso, ProviderId, Rev } from "../primitives.ts";

export const RunConfig = z.object({
  projectId: ProjectId,
  run: z.string().nullable(),
  beforeEachRun: z.string().nullable(),
  cwd: z.string().optional(),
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
