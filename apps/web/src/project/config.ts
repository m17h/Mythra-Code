// Pure helpers for the project surfaces: what the agent-config controls offer and write, and the
// text edits behind the instructions sync switch. No React, no engine calls, so they can be tested.
import type {
  AgentRole,
  AgentSettingsLayer,
  ResolvedAgentConfig,
  ValueOrigin,
} from "@mythra/protocol";

// ── Roles ──────────────────────────────────────────────────────────────────────────────────────

export const ROLES: readonly { id: AgentRole; label: string; desc: string }[] = [
  { id: "main", label: "Threads", desc: "Every new thread in this project" },
  { id: "implementation", label: "Implementation", desc: "Sub-agents that write code" },
  { id: "research", label: "Research", desc: "Sub-agents that read and look things up" },
  { id: "review", label: "Review", desc: "Sub-agents that review changes" },
  { id: "test", label: "Tests", desc: "Sub-agents that write and run tests" },
  { id: "general", label: "Other sub-agents", desc: "Anything else an agent hands off" },
];

// ── Sub-agent depth (decisions/0008 §2) ────────────────────────────────────────────────────────

/** One level, like T3 Code's sub-agents: the UI never offers more, whatever a file says. */
export const MAX_DEPTH = 1;

/** The depths the UI offers: none, or one level. Never above `MAX_DEPTH`. */
export function depthChoices(): readonly number[] {
  return Array.from({ length: MAX_DEPTH + 1 }, (_, i) => i);
}

/** What the switch shows for a stored depth: on for any depth ≥ 1 (a deeper file still means "on"). */
export function shownDepth(stored: number): 0 | 1 {
  return stored >= 1 ? 1 : 0;
}

/** The value written when the user flips "Agents may start sub-agents". */
export function depthFor(on: boolean): number {
  return Math.min(on ? 1 : 0, MAX_DEPTH);
}

// ── Layers and patches ─────────────────────────────────────────────────────────────────────────

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
/** A patch in the project file's format: `null` removes a key, objects merge. */
export type Patch = { [k: string]: Json };

const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Applies a patch to a layer the way the engine applies it to `.mythra/project.json`, so the
 * personal override (which `projectConfig.setPersonal` replaces whole) takes the same patches.
 * Empty objects left behind are dropped.
 */
export function applyPatch(layer: AgentSettingsLayer | null, patch: Patch): AgentSettingsLayer {
  const merge = (into: Record<string, unknown>, p: Record<string, unknown>) => {
    const out: Record<string, unknown> = { ...into };
    for (const [k, v] of Object.entries(p)) {
      if (v === null) delete out[k];
      else if (plain(v)) {
        const next = merge(plain(out[k]) ? (out[k] as Record<string, unknown>) : {}, v);
        if (Object.keys(next).length) out[k] = next;
        else delete out[k];
      } else out[k] = v;
    }
    return out;
  };
  return merge((layer ?? {}) as Record<string, unknown>, patch) as AgentSettingsLayer;
}

/** The fields a layer sets that would beat the chosen preset (shown as "your own settings win"). */
export function overridesInLayer(layer: AgentSettingsLayer | null | undefined): string[] {
  if (!layer) return [];
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    // A role (provider, model, effort) is one setting: the person picked it in one place.
    if (plain(v) && !/^roles\.[^.]+$/.test(path))
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    else if (v !== undefined) out.push(path);
  };
  for (const key of ["access", "roles", "subagents", "followUps"] as const) walk(layer[key], key);
  return out;
}

/** A patch that removes the given dotted paths from a layer (each leaf set to null). */
export function clearPaths(paths: readonly string[]): Patch {
  const patch: Patch = {};
  for (const p of paths) {
    const parts = p.split(".");
    let at: Patch = patch;
    parts.forEach((k, i) => {
      if (i === parts.length - 1) at[k] = null;
      else {
        if (!plain(at[k])) at[k] = {};
        at = at[k] as Patch;
      }
    });
  }
  return patch;
}

/** Where an effective value came from, in words ("Careful preset", "Your override", ...). */
export function originLabel(
  resolved: ResolvedAgentConfig | undefined,
  path: string,
  presets: ReadonlyMap<string, string>,
): string | undefined {
  const o: ValueOrigin | undefined = resolved?.origins[path];
  if (!o) return undefined;
  if (o.inheritedFrom === "main") return "Same as Threads";
  switch (o.source) {
    case "builtin":
      return "Default";
    case "preset":
      return `${presets.get(o.presetId ?? "") ?? "Preset"} preset`;
    case "project":
      return "This project";
    case "personal":
      return "Only you";
  }
}

// ── Instructions sync (decisions/0004) ─────────────────────────────────────────────────────────

/** Whether a line of CLAUDE.md is the `@AGENTS.md` import the engine writes when it links them. */
export function isAgentsImport(line: string): boolean {
  return /^\s*@(\.\/)?AGENTS\.md\s*$/.test(line);
}

/** Whether a CLAUDE.md says nothing of its own: all it does is import AGENTS.md. */
export function onlyImportsAgents(text: string): boolean {
  const lines = text.split("\n").filter((l) => l.trim());
  return lines.length > 0 && lines.every((l) => /^\s*@(\.{1,2}\/)?AGENTS\.md\s*$/.test(l));
}

/**
 * Turning sync off: CLAUDE.md gets its own copy of AGENTS.md's text in place of the import, so
 * Claude Code keeps reading the same rules today, and any Claude-only text below the import stays.
 * Returns null when CLAUDE.md has no import line to replace.
 */
export function unlinkClaude(claudeText: string, agentsText: string): string | null {
  const lines = claudeText.split("\n");
  const at = lines.findIndex(isAgentsImport);
  if (at < 0) return null;
  const copy = agentsText.replace(/\n+$/, "").split("\n");
  return [...lines.slice(0, at), ...copy, ...lines.slice(at + 1)].join("\n");
}

/** A starting AGENTS.md from what the engine found: the Run command and the suggested checks. */
export function starterInstructions(facts: {
  name: string;
  run?: string | null | undefined;
  beforeEachRun?: string | null | undefined;
  checks: readonly string[];
}): string {
  const lines = [`# ${facts.name}`, ""];
  if (facts.beforeEachRun) lines.push(`- Set up with \`${facts.beforeEachRun}\`.`);
  if (facts.run) lines.push(`- Run the app with \`${facts.run}\`.`);
  if (facts.checks.length) {
    const list = facts.checks.map((c) => `\`${c}\``).join(" and ");
    lines.push(`- Before you hand back, run ${list} and make them pass.`);
  }
  lines.push("- Keep changes to the files your task needs.");
  return `${lines.join("\n")}\n`;
}
