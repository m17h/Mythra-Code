// "What this agent sees" (PLAN.md §3, M3.6; product.md §2.18): what a thread's provider session was
// given when it opened, as the engine recorded it, set against what the next run would get now.
import { z } from "zod";
import { ThreadId } from "../ids.ts";
import { AccessLevel, Count, Iso, ProviderId, Sha256Hex } from "../primitives.ts";
import { ContextPreview } from "./desk.ts";

/**
 * How a layer compares with what the next run would get: `added` and `removed` are layers only one
 * side has. A session that hasn't opened yet reports everything as `same`.
 */
export const AgentContextChange = z.enum(["same", "changed", "added", "removed"]);
export type AgentContextChange = z.infer<typeof AgentContextChange>;

export const AgentContextSource = z.discriminatedUnion("type", [
  /** An instruction file. `via`: the user's own global file, Agent Relay's, or the project's. */
  z.object({
    type: z.literal("file"),
    path: z.string(),
    via: z.enum(["user", "relay", "project"]),
  }),
  /** A Mythra setting: Settings' sub-agent guidance, or the project's disabled skills. */
  z.object({ type: z.literal("setting"), setting: z.enum(["subagentGuidance", "disabledSkills"]) }),
  /** Written by Mythra itself (its tool instructions, the skills index). */
  z.object({ type: z.literal("mythra") }),
]);
export type AgentContextSource = z.infer<typeof AgentContextSource>;

export const AgentContextLayer = z.object({
  /** Stable across sessions: `file:<path>` or `mythra:<name>`. */
  id: z.string().min(1),
  kind: z.enum([
    "globalInstructions",
    "projectInstructions",
    "localInstructions",
    "skillsIndex",
    "skillPolicy",
    "agentTools",
    "subagentGuidance",
  ]),
  source: AgentContextSource,
  /** `native`: the provider loads it itself. `injected`: the engine sent it with the session. */
  origin: z.enum(["native", "injected"]),
  bytes: Count,
  digest: Sha256Hex,
  truncated: z.boolean(),
  /** The exact text the engine sent (injected layers only; a native file is read by the provider). */
  text: z.string().optional(),
  change: AgentContextChange,
});
export type AgentContextLayer = z.infer<typeof AgentContextLayer>;

export const AgentContextSkill = ContextPreview.shape.skills.element.extend({
  /** The skills folder it was found in. */
  root: z.string(),
  /**
   * Turned off for this project (agent config `skills.disabled`) as it stands now, i.e. for the
   * next run; `visibility` is how the session saw it.
   */
  disabled: z.boolean(),
  change: AgentContextChange,
});
export type AgentContextSkill = z.infer<typeof AgentContextSkill>;

export const AgentContextMcpServer = z.object({
  name: z.string(),
  /** Never carries the session's credential. */
  url: z.string(),
  origin: z.literal("mythra"),
  /** Tools loaded up front rather than on demand. */
  alwaysLoad: z.array(z.string()),
  change: AgentContextChange,
});
export type AgentContextMcpServer = z.infer<typeof AgentContextMcpServer>;

export const AgentContextBindingField = z.enum([
  "provider",
  "model",
  "effort",
  "permissionMode",
  "accessLevel",
  "isolated",
  "cwd",
]);
export type AgentContextBindingField = z.infer<typeof AgentContextBindingField>;

export const AgentContext = z.object({
  threadId: ThreadId,
  /**
   * The session the layers describe; null when none opened since the engine started, and then the
   * layers are what the next run will get. `live: false` means it has ended and the next run opens
   * (or resumes) a new one; `idleClosedAt`: the engine ended it then, as nothing used it.
   */
  session: z
    .object({
      live: z.boolean(),
      openedAt: Iso,
      generation: Count,
      resumed: z.boolean(),
      idleClosedAt: Iso.optional(),
    })
    .nullable(),
  provider: ProviderId,
  model: z.string(),
  effort: z.string().nullable(),
  permissionMode: z.string(),
  accessLevel: AccessLevel,
  isolated: z.boolean(),
  cwd: z.string(),
  /** Binding fields the thread has changed since the session opened: the next run uses the new ones. */
  bindingChanges: z.array(AgentContextBindingField),
  /** In the order the provider gets them; native files first. Removed layers come last. */
  layers: z.array(AgentContextLayer),
  skills: z.array(AgentContextSkill),
  /** MCP servers the engine adds; the provider's own configured servers aren't listed. */
  mcpServers: z.array(AgentContextMcpServer),
  /** Bytes of every injected layer (Relay's files are capped at 128 KiB each, 256 KiB in all). */
  injectedBytes: Count,
  problems: ContextPreview.shape.problems,
});
export type AgentContext = z.infer<typeof AgentContext>;
