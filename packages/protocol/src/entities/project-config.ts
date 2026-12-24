// Project instructions and per-project agent configuration (PLAN.md M3.17, M3.18).
// These are the shapes the UI reads; storage, merging and file writes live in @mythra/project-config.
// No methods or topics yet: the engine adds them when it wires the package (see PROGRESS.md).
import { z } from "zod";
import { AccessLevel, Count, ProviderId, Sha256Hex } from "../primitives.ts";
import { ChildRole } from "./children.ts";

// ── Agent configuration ────────────────────────────────────────────────────────────────────────

/** `main` is a top-level thread the user starts; the rest are sub-agent roles (subagents.md §2). */
export const AgentRole = z.enum(["main", ...ChildRole.options]);
export type AgentRole = z.infer<typeof AgentRole>;

/** Unset fields fall back to the `main` role, then to the engine's per-provider defaults. */
export const RoleDefaults = z.object({
  provider: ProviderId.optional(),
  model: z.string().min(1).optional(),
  /** Provider-specific (`Capabilities.efforts`); the engine drops a value the provider lacks. */
  effort: z.string().min(1).optional(),
});
export type RoleDefaults = z.infer<typeof RoleDefaults>;

export const SkillPolicy = z.object({
  /** Skill names the engine leaves out of injected indexes and tells agents not to use. */
  disabled: z.array(z.string().min(1)),
});
export type SkillPolicy = z.infer<typeof SkillPolicy>;

export const DelegationTarget = z.object({
  provider: ProviderId,
  /** Omitted: any model of that provider. */
  model: z.string().min(1).optional(),
});
export type DelegationTarget = z.infer<typeof DelegationTarget>;

/** subagents.md §5.4 and §6: the engine enforces these in the handler, never in the prompt. */
export const SubagentLimits = z.object({
  maxDepth: z.int().min(0).max(5),
  /**
   * At work at once in one thread, when the project has a limit of its own. The user's
   * `settings.subagentsAtOnce` applies as well: the smaller one counts, and the rest wait.
   */
  maxActiveChildren: z.int().min(1).optional(),
  /** Stops a run that delegates in a loop; more than this is refused, not queued. */
  maxLaunchesPerRun: z.int().min(1),
  allowedTargets: z.union([z.literal("any"), z.array(DelegationTarget)]),
  paidLaunch: z.enum(["confirm", "notify"]),
});
export type SubagentLimits = z.infer<typeof SubagentLimits>;

/** When the launching thread is woken about a thread it launched (M3.19). */
export const FollowUpWhen = z.enum(["finished", "checksPassed", "afterDelay"]);
export type FollowUpWhen = z.infer<typeof FollowUpWhen>;

export const FollowUpPolicy = z.object({
  /** Agents may start new top-level threads in this project. */
  agentsMayLaunch: z.boolean(),
  defaultWhen: FollowUpWhen,
  /** Used by `afterDelay`. */
  delayMinutes: z
    .int()
    .min(1)
    .max(24 * 60),
  /** Open follow-ups per launching thread. */
  maxPending: z.int().min(1).max(50),
});
export type FollowUpPolicy = z.infer<typeof FollowUpPolicy>;

/** Every effective value, after merging (see `ResolvedAgentConfig`). */
export const EffectiveAgentSettings = z.object({
  roles: z.record(AgentRole, RoleDefaults),
  access: AccessLevel,
  skills: SkillPolicy,
  subagents: SubagentLimits,
  followUps: FollowUpPolicy,
});
export type EffectiveAgentSettings = z.infer<typeof EffectiveAgentSettings>;

/** One layer (preset, project file, personal override): every field optional. */
export const AgentSettingsLayer = z.object({
  /** Base preset id; the personal layer's choice beats the project's. Ignored inside a preset. */
  preset: z.string().min(1).optional(),
  roles: z.partialRecord(AgentRole, RoleDefaults).optional(),
  access: AccessLevel.optional(),
  skills: SkillPolicy.partial().optional(),
  subagents: SubagentLimits.partial().optional(),
  followUps: FollowUpPolicy.partial().optional(),
});
export type AgentSettingsLayer = z.infer<typeof AgentSettingsLayer>;

export const AgentPreset = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string(),
  builtin: z.boolean(),
  settings: AgentSettingsLayer.omit({ preset: true }),
});
export type AgentPreset = z.infer<typeof AgentPreset>;

export const AgentConfigSource = z.enum(["builtin", "preset", "project", "personal"]);
export type AgentConfigSource = z.infer<typeof AgentConfigSource>;

export const ValueOrigin = z.object({
  source: AgentConfigSource,
  /** Set when `source` is `preset`. */
  presetId: z.string().optional(),
  /** A sub-agent role field that came from the `main` role. */
  inheritedFrom: z.literal("main").optional(),
});
export type ValueOrigin = z.infer<typeof ValueOrigin>;

export const ResolvedAgentConfig = z.object({
  effective: EffectiveAgentSettings,
  preset: z.object({ id: z.string(), label: z.string() }).nullable(),
  /** Keyed by dotted path of each leaf in `effective`, e.g. `roles.review.model`, `subagents.maxDepth`. */
  origins: z.record(z.string(), ValueOrigin),
  problems: z.array(z.object({ source: AgentConfigSource, path: z.string(), detail: z.string() })),
  /**
   * A level above "Ask first" that the repository's file asks for. It doesn't count until the user
   * chooses it in Mythra (decisions/0018).
   */
  refusedAccess: AccessLevel.optional(),
  /** The same for limits looser than the user's own, or than Mythra's defaults. */
  refusedLimits: AgentSettingsLayer.pick({ subagents: true, followUps: true }).optional(),
});
export type ResolvedAgentConfig = z.infer<typeof ResolvedAgentConfig>;

// ── Instructions ───────────────────────────────────────────────────────────────────────────────

export const InstructionFileKind = z.enum([
  "agents", // AGENTS.md
  "agentsOverride", // AGENTS.override.md (Codex reads it instead of AGENTS.md in that folder)
  "claude", // CLAUDE.md
  "claudeDir", // .claude/CLAUDE.md
  "claudeLocal", // CLAUDE.local.md (personal, usually gitignored)
]);
export type InstructionFileKind = z.infer<typeof InstructionFileKind>;

/**
 * How a provider gets a file when a thread runs at the project root:
 * `startup` it loads the file itself; `onDemand` only when it works on files in that folder;
 * `imported` through another file's `@path` import; `injected` the engine adds it;
 * `shadowed` an override file in the same folder wins; `no` never.
 */
export const InstructionLoad = z.enum([
  "startup",
  "onDemand",
  "imported",
  "injected",
  "shadowed",
  "no",
]);
export type InstructionLoad = z.infer<typeof InstructionLoad>;

export const InstructionLayerInfo = z.object({
  /** `ancestor`: a folder above the project root inside the same repo (a monorepo package). */
  scope: z.enum(["global", "ancestor", "project", "nested"]),
  /** Null for a global file Relay names that isn't one of the standard names. */
  kind: InstructionFileKind.nullable(),
  source: z.enum(["claude-user", "codex-home", "relay-global", "project"]),
  path: z.string(),
  /** Relative to the project root, `/`-separated; null for global files. */
  relPath: z.string().nullable(),
  /** Global and ancestor files are shown read-only (Agent Relay owns the global ones). */
  readOnly: z.boolean(),
  bytes: Count,
  /** sha256 of the file's bytes; pass it back as `expectedRevision` when writing. */
  revision: Sha256Hex.nullable(),
  loads: z.partialRecord(ProviderId, InstructionLoad),
  /** Holds Agent Relay's managed skills block. */
  relayBlock: z.boolean(),
});
export type InstructionLayerInfo = z.infer<typeof InstructionLayerInfo>;

export const InstructionsSyncState = z.enum([
  "none", // neither file
  "agentsOnly", // AGENTS.md only: Claude sees nothing until CLAUDE.md imports it
  "claudeOnly", // CLAUDE.md only: Codex sees nothing
  "linked", // CLAUDE.md imports AGENTS.md: in sync by construction
  "mirrored", // both, same text: in sync today, can drift
  "diverged", // both, different text, no import: a conflict the user resolves
]);
export type InstructionsSyncState = z.infer<typeof InstructionsSyncState>;

export const InstructionsSyncStatus = z.object({
  dir: z.string(),
  state: InstructionsSyncState,
  agents: z.object({ path: z.string(), revision: Sha256Hex.nullable() }),
  claude: z.object({ path: z.string(), revision: Sha256Hex.nullable() }),
});
export type InstructionsSyncStatus = z.infer<typeof InstructionsSyncStatus>;

export const InstructionsProblem = z.object({
  kind: z.enum([
    "diverged",
    "codexDocOverCap",
    "unreadable",
    "unsupportedEncoding",
    "scanTruncated",
  ]),
  path: z.string().optional(),
  detail: z.string(),
});
export type InstructionsProblem = z.infer<typeof InstructionsProblem>;

export const InstructionsOverview = z.object({
  projectRoot: z.string(),
  layers: z.array(InstructionLayerInfo),
  /** Sync between AGENTS.md and CLAUDE.md in every folder that has either. */
  sync: z.array(InstructionsSyncStatus),
  problems: z.array(InstructionsProblem),
});
export type InstructionsOverview = z.infer<typeof InstructionsOverview>;
