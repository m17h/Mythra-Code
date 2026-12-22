// Effective agent settings for a project: built-in defaults → preset → project file → personal
// override, each later layer winning field by field. Every effective value records where it came
// from so the UI can say "Fast preset" or "your override" next to it. Access and the limits on
// sub-agents and follow-ups are the exception: the project file alone never loosens them (access.ts,
// limits.ts).
import {
  type AgentConfigSource,
  type AgentPreset,
  AgentRole,
  type AgentSettingsLayer,
  type EffectiveAgentSettings,
  type ResolvedAgentConfig,
  type ValueOrigin,
} from "@mythra/protocol";
import { projectAccess } from "./access.ts";
import { settingsFromRaw } from "./config-file.ts";
import { projectLimits } from "./limits.ts";

/**
 * subagents.md §5.4 and §6 defaults; `ask` is the narrowest mode that still lets an agent edit.
 * Paid sub-agent launches don't wait for Morgan (decisions/0006): `confirm` is an opt-in only.
 */
export const BUILTIN_DEFAULTS: EffectiveAgentSettings = {
  roles: Object.fromEntries(
    AgentRole.options.map((r) => [r, {}]),
  ) as EffectiveAgentSettings["roles"],
  access: "ask",
  skills: { disabled: [] },
  // One level, like T3 Code (decisions/0008): a sub-agent can't start sub-agents of its own.
  subagents: {
    maxDepth: 1,
    maxActiveChildren: 6,
    maxLaunchesPerRun: 12,
    allowedTargets: "any",
    paidLaunch: "notify",
  },
  followUps: { agentsMayLaunch: true, defaultWhen: "finished", delayMinutes: 30, maxPending: 10 },
};

export const BUILTIN_PRESETS: readonly AgentPreset[] = [
  {
    id: "careful",
    label: "Careful",
    description:
      "Asks before edits and commands, thinks harder, delegates little and launches no threads.",
    builtin: true,
    settings: {
      access: "ask",
      roles: { main: { effort: "high" }, review: { effort: "high" } },
      subagents: { maxDepth: 1, maxActiveChildren: 2, maxLaunchesPerRun: 4 },
      followUps: { agentsMayLaunch: false },
    },
  },
  {
    id: "fast",
    label: "Fast",
    description: "Edits without asking, lighter reasoning, a few parallel helpers.",
    builtin: true,
    settings: {
      access: "autoEdit",
      roles: { main: { effort: "low" } },
      subagents: { maxDepth: 1, maxActiveChildren: 4 },
    },
  },
  {
    id: "autonomous",
    label: "Autonomous",
    description: "Full access, more delegation, launches and follows up on its own threads.",
    builtin: true,
    settings: {
      access: "full",
      subagents: {
        maxActiveChildren: 6,
        maxLaunchesPerRun: 20,
      },
      followUps: { agentsMayLaunch: true, defaultWhen: "checksPassed" },
    },
  },
];

type Leaf = unknown;
type Tree = { [k: string]: Tree | Leaf };

function isPlain(v: unknown): v is Tree {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Copies every defined leaf of `layer` onto `into` and records its origin. Arrays are leaves. */
function overlay(
  into: Tree,
  layer: Tree,
  origin: ValueOrigin,
  origins: Record<string, ValueOrigin>,
  prefix = "",
): void {
  for (const [k, v] of Object.entries(layer)) {
    if (v === undefined) continue;
    const path = prefix ? `${prefix}.${k}` : k;
    if (isPlain(v)) {
      if (!isPlain(into[k])) into[k] = {};
      overlay(into[k] as Tree, v, origin, origins, path);
    } else {
      into[k] = Array.isArray(v) ? [...v] : v;
      origins[path] = origin;
    }
  }
}

export interface ResolveInput {
  /** The project file's valid sections (`readProjectConfig(...).settings`). */
  project?: AgentSettingsLayer | null | undefined;
  /** The user's own override for this project, from the engine's database; validated here. */
  personal?: unknown;
  /** User-saved presets; a built-in id can't be replaced. */
  customPresets?: readonly AgentPreset[] | undefined;
}

export function resolveAgentConfig(input: ResolveInput = {}): ResolvedAgentConfig {
  const problems: ResolvedAgentConfig["problems"] = [];
  let personal: AgentSettingsLayer = {};
  if (input.personal !== undefined && input.personal !== null) {
    if (isPlain(input.personal)) {
      const parsed = settingsFromRaw(input.personal as Parameters<typeof settingsFromRaw>[0]);
      personal = parsed.settings;
      for (const p of parsed.problems) problems.push({ source: "personal", ...p });
    } else problems.push({ source: "personal", path: "", detail: "not an object" });
  }
  const project = input.project ?? {};
  const presets = [
    ...BUILTIN_PRESETS,
    ...(input.customPresets ?? []).filter((p) => !BUILTIN_PRESETS.some((b) => b.id === p.id)),
  ];
  const presetId = personal.preset ?? project.preset;
  const preset = presetId ? (presets.find((p) => p.id === presetId) ?? null) : null;
  if (presetId && !preset) {
    const source: AgentConfigSource = personal.preset ? "personal" : "project";
    problems.push({ source, path: "preset", detail: `unknown preset "${presetId}"; using none` });
  }

  const effective = structuredClone(BUILTIN_DEFAULTS) as unknown as Tree;
  const origins: Record<string, ValueOrigin> = {};
  overlay({}, BUILTIN_DEFAULTS as unknown as Tree, { source: "builtin" }, origins);
  if (preset)
    overlay(effective, preset.settings as Tree, { source: "preset", presetId: preset.id }, origins);
  const { preset: _p1, ...projectSettings } = project;
  const { preset: _p2, ...personalSettings } = personal;
  overlay(effective, projectSettings as Tree, { source: "project" }, origins);
  overlay(effective, personalSettings as Tree, { source: "personal" }, origins);
  const access = projectAccess(project, personal, presets);
  effective.access = access.access;
  origins.access = originOf(access.from, (l) => l.access, { project, personal }, preset?.id);
  const { limits, refused } = projectLimits(project, personal, presets, BUILTIN_DEFAULTS);
  for (const { section, key, value, from } of limits) {
    (effective[section] as Tree)[key] = value;
    const own = (l: AgentSettingsLayer) => (l[section] as Tree | undefined)?.[key];
    origins[`${section}.${key}`] = originOf(from, own, { project, personal }, preset?.id);
  }

  // A sub-agent role inherits each unset field from `main`, except that a role on another provider
  // never takes main's model or effort (a Claude model id means nothing to Codex).
  const roles = (effective as unknown as EffectiveAgentSettings).roles;
  for (const role of AgentRole.options) {
    if (role === "main") continue;
    const own = roles[role].provider;
    const otherProvider = own !== undefined && own !== roles.main.provider;
    for (const field of ["provider", "model", "effort"] as const) {
      const value = roles.main[field];
      if (roles[role][field] !== undefined || value === undefined) continue;
      if (otherProvider && field !== "provider") continue;
      (roles[role] as Record<string, unknown>)[field] = value;
      const from = origins[`roles.main.${field}`];
      if (from) origins[`roles.${role}.${field}`] = { ...from, inheritedFrom: "main" };
    }
  }
  return {
    effective: effective as unknown as EffectiveAgentSettings,
    preset: preset ? { id: preset.id, label: preset.label } : null,
    origins,
    problems,
    ...(access.refused ? { refusedAccess: access.refused } : {}),
    ...(refused ? { refusedLimits: refused } : {}),
  };
}

function originOf(
  from: "personal" | "project" | null,
  own: (layer: AgentSettingsLayer) => unknown,
  layers: { project: AgentSettingsLayer; personal: AgentSettingsLayer },
  presetId: string | undefined,
): ValueOrigin {
  if (!from) return { source: "builtin" };
  return own(layers[from]) !== undefined || !presetId
    ? { source: from }
    : { source: "preset", presetId };
}
