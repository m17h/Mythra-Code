// The other `/mcp` agent tools (PLAN M3.5): `mythra_report`, Run control and checks. Inputs are
// validated with these schemas and advertised as JSON Schema generated from them, like the
// delegation tools. Run and checks go through the same engine commands the UI uses, as the agent
// principal, so approval rules (lifecycle.md S2) are the features' own.
import { z } from "zod";
import { MAX_RUN_COMMANDS, RunCommandDraft } from "../entities/run.ts";
import { AskInput, AskResult } from "./ask.ts";
import { DELEGATION_TOOLS, McpReport } from "./delegation.ts";
import { FOLLOWUP_TOOLS } from "./followups.ts";
import { ShowInput, ShowResult } from "./show.ts";
import { THREAD_TOOLS } from "./threads.ts";

const ListOfText = z.array(z.string().max(4000)).max(50);

export const ReportInput = z.strictObject({
  summary: z.string().min(1).max(16_000).describe("What you did and the outcome, in a few lines."),
  verified: ListOfText.default([]).describe("What you checked yourself, and how."),
  notVerified: ListOfText.default([]).describe("What you didn't or couldn't check."),
  risks: ListOfText.default([]),
  followUps: ListOfText.default([]),
});

export const ReportResult = z.object({ recorded: z.literal(true), report: McpReport });

const Draft = RunCommandDraft.shape;

const RunCommandInput = z.strictObject({
  name: Draft.name.describe("What the menu calls it, like Dev server, Tests or Build."),
  command: Draft.run.describe("One shell line. It must work without anyone typing anything."),
  beforeEachRun: Draft.beforeEachRun
    .optional()
    .describe("Runs first every time, like npm install; if it fails, command doesn't start."),
  cwd: Draft.cwd.describe("Folder to run in, relative to the project. Default: its root."),
  url: Draft.url.describe("The page to open. Only if the command doesn't print its address."),
  default: z.boolean().optional().describe("The one the Run button itself starts."),
});

/** A call that waited for the user's approval in vain is made again with only its `requestId`. */
const WAIT_ON = z.string().optional().describe("Keep waiting for an approval you asked for.");

export const RunCommandsInput = z.strictObject({
  save: z
    .array(RunCommandInput)
    .max(MAX_RUN_COMMANDS)
    .optional()
    .describe("Commands to add, or to replace by name."),
  remove: z.array(z.string()).max(MAX_RUN_COMMANDS).optional().describe("Names to remove."),
  requestId: WAIT_ON,
});

/** `waiting`: the user hasn't approved yet. `declined`: they said no, or the question closed. */
const GateStatus = z.enum(["waiting", "declined"]);

export const RunCommandsResult = z.object({
  status: z.enum(["ok", ...GateStatus.options]),
  commands: z.array(RunCommandInput),
  requestId: z.string().optional(),
  next: z.string().optional(),
});

export const RunStartInput = z.strictObject({
  name: z.string().optional().describe("Which saved command. Default: the project's default."),
  requestId: WAIT_ON,
});

export const RunStartResult = z.object({
  /** The Run's state, or `waiting`/`declined` while there's no Run. */
  status: z.string(),
  runSessionId: z.string().optional(),
  exitCode: z.int().nullable().optional(),
  /** What it printed in its first moments. */
  output: z.string().optional(),
  links: z.array(z.string()).optional(),
  requestId: z.string().optional(),
  next: z.string(),
});

export const RunStopInput = z.strictObject({
  runSessionId: z.string().optional().describe("Default: this thread's current Run."),
  requestId: WAIT_ON,
});

export const RunStopResult = z.object({
  status: z.enum(["stopping", ...GateStatus.options]),
  requestId: z.string().optional(),
  next: z.string().optional(),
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

export const OTHER_TOOLS = {
  mythra_report: { access: "mutate", input: ReportInput, result: ReportResult },
  mythra_ask: { access: "mutate", input: AskInput, result: AskResult },
  mythra_show: { access: "mutate", input: ShowInput, result: ShowResult },
  mythra_run_commands: { access: "mutate", input: RunCommandsInput, result: RunCommandsResult },
  mythra_run_start: { access: "mutate", input: RunStartInput, result: RunStartResult },
  mythra_run_stop: { access: "mutate", input: RunStopInput, result: RunStopResult },
  mythra_run_read: { access: "read", input: RunReadInput, result: RunReadResult },
} as const;

/** Every tool the engine's `/mcp` server can offer. Names are unique and prefixed (CODEX-007). */
export const AGENT_TOOLS = {
  ...DELEGATION_TOOLS,
  ...FOLLOWUP_TOOLS,
  ...THREAD_TOOLS,
  ...OTHER_TOOLS,
} as const;
export type AgentToolName = keyof typeof AGENT_TOOLS;
export const AGENT_TOOL_NAMES = Object.keys(AGENT_TOOLS) as AgentToolName[];

export function agentToolJsonSchema(name: AgentToolName) {
  return z.toJSONSchema(AGENT_TOOLS[name].input, { io: "input" });
}

export type ReportArgs = z.output<typeof ReportInput>;
export type RunCommandsArgs = z.output<typeof RunCommandsInput>;
export type RunCommandsOutcome = z.infer<typeof RunCommandsResult>;
export type RunStartArgs = z.output<typeof RunStartInput>;
export type RunStartOutcome = z.infer<typeof RunStartResult>;
export type RunStopArgs = z.output<typeof RunStopInput>;
export type RunStopOutcome = z.infer<typeof RunStopResult>;
export type RunReadArgs = z.output<typeof RunReadInput>;
