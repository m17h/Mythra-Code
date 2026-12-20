// The other `/mcp` agent tools (PLAN M3.5): `mythra_report`, Run control and checks. Inputs are
// validated with these schemas and advertised as JSON Schema generated from them, like the
// delegation tools. Run and checks go through the same engine commands the UI uses, as the agent
// principal, so approval rules (lifecycle.md S2) are the features' own.
import { z } from "zod";
import { DELEGATION_TOOLS, McpReport } from "./delegation.ts";
import { FOLLOWUP_TOOLS } from "./followups.ts";
import { ShowInput, ShowResult } from "./show.ts";

const ListOfText = z.array(z.string().max(4000)).max(50);

export const ReportInput = z.strictObject({
  summary: z.string().min(1).max(16_000).describe("What you did and the outcome, in a few lines."),
  verified: ListOfText.default([]).describe("What you checked yourself, and how."),
  notVerified: ListOfText.default([]).describe("What you didn't or couldn't check."),
  risks: ListOfText.default([]),
  followUps: ListOfText.default([]),
});

export const ReportResult = z.object({ recorded: z.literal(true), report: McpReport });

export const RunStartInput = z.strictObject({});

/** `awaiting_approval`: Morgan must approve it in Mythra first (no full access). */
export const RunStartResult = z.object({
  runSessionId: z.string(),
  status: z.string(),
  next: z.string(),
});

export const RunStopInput = z.strictObject({
  runSessionId: z.string().optional().describe("Default: this thread's current Run."),
});

export const RunReadInput = z.strictObject({
  runSessionId: z.string().optional().describe("Default: this thread's current or last Run."),
  offset: z.int().min(0).optional().describe("Byte offset; default: the last maxBytes."),
  maxBytes: z.int().min(1).max(30_000).default(8_000),
});

export const RunReadResult = z.object({
  runSessionId: z.string(),
  status: z.string(),
  exitCode: z.int().nullable(),
  output: z.string(),
  offset: z.int().min(0),
  nextOffset: z.int().min(0),
  eof: z.boolean(),
  links: z.array(z.object({ kind: z.string(), target: z.string() })),
});

export const ChecksRunInput = z.strictObject({
  checkIds: z.array(z.string()).max(50).optional().describe("Default: every approved check."),
});

export const ChecksStatusInput = z.strictObject({
  checkRunIds: z.array(z.string()).min(1).max(50),
});

export const CheckRunSummary = z.object({
  checkRunId: z.string(),
  status: z.string(),
  exitCode: z.int().nullable(),
  outputTail: z.string(),
});

export const OTHER_TOOLS = {
  mythra_report: { access: "mutate", input: ReportInput, result: ReportResult },
  mythra_show: { access: "mutate", input: ShowInput, result: ShowResult },
  mythra_run_start: { access: "mutate", input: RunStartInput, result: RunStartResult },
  mythra_run_stop: { access: "mutate", input: RunStopInput, result: z.object({}) },
  mythra_run_read: { access: "read", input: RunReadInput, result: RunReadResult },
  mythra_checks_run: {
    access: "mutate",
    input: ChecksRunInput,
    result: z.object({ checkRunIds: z.array(z.string()), next: z.string() }),
  },
  mythra_checks_status: {
    access: "read",
    input: ChecksStatusInput,
    result: z.object({ checkRuns: z.array(CheckRunSummary) }),
  },
} as const;

/** Every tool the engine's `/mcp` server can offer. Names are unique and prefixed (CODEX-007). */
export const AGENT_TOOLS = { ...DELEGATION_TOOLS, ...FOLLOWUP_TOOLS, ...OTHER_TOOLS } as const;
export type AgentToolName = keyof typeof AGENT_TOOLS;
export const AGENT_TOOL_NAMES = Object.keys(AGENT_TOOLS) as AgentToolName[];

export function agentToolJsonSchema(name: AgentToolName) {
  return z.toJSONSchema(AGENT_TOOLS[name].input, { io: "input" });
}

export type ReportArgs = z.output<typeof ReportInput>;
