// Words for "What this agent sees". The engine reports facts (origin, change, visibility); these turn
// them into the sentences the panel shows. No provider names here: callers pass the product name.
import type { AgentContextChange, AgentContextLayer, AgentContextSkill } from "@mythra/protocol";

export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** `C:\Users\me\code\app\CLAUDE.md` → `…\code\app\CLAUDE.md` when it's long. */
export function shortPath(path: string, keep = 3): string {
  const parts = path.split(/([\\/])/);
  const names = parts.filter((_, i) => i % 2 === 0);
  if (names.length <= keep + 1) return path;
  const sep = path.includes("\\") ? "\\" : "/";
  return `…${sep}${names.slice(-keep).join(sep)}`;
}

export function layerTitle(l: AgentContextLayer): string {
  if (l.source.type === "file") return baseName(l.source.path);
  switch (l.kind) {
    case "agentTools":
      return "Mythra's tool instructions";
    case "subagentGuidance":
      return "Sub-agent guidance";
    case "skillsIndex":
      return "Skills index";
    case "skillPolicy":
      return "Skills turned off";
    default:
      return l.kind;
  }
}

export function layerScope(l: AgentContextLayer): string {
  if (l.source.type === "file") {
    const via = { relay: "via Agent Relay", user: "your own file", project: "the project" }[
      l.source.via
    ];
    if (l.kind === "globalInstructions") return `Global · ${via}`;
    if (l.kind === "localInstructions") return "Local · just you";
    return "Project";
  }
  if (l.source.type === "setting") {
    return l.source.setting === "subagentGuidance" ? "From Settings" : "From this project's skills";
  }
  return "Written by Mythra";
}

export function loadLine(origin: AgentContextLayer["origin"], provider: string): string {
  return origin === "native" ? `${provider} reads it itself` : "Mythra sends it with the session";
}

/** The "changes apply on the next run" note, or null when nothing changed. */
export function changeNote(change: AgentContextChange): string | null {
  switch (change) {
    case "changed":
      return "Changed since this session started. Changes apply on the next run.";
    case "added":
      return "New since this session started. It applies on the next run.";
    case "removed":
      return "Gone since this session started. The next run won't have it.";
    default:
      return null;
  }
}

export function skillLoad(s: AgentContextSkill, provider: string): string {
  if (s.disabled) {
    return s.visibility === "hidden"
      ? "Off for you in this project"
      : "Turned off for the next run";
  }
  if (s.visibility === "hidden" && s.change === "changed") return "Turned on for the next run";
  if (s.visibility === "native") return `${provider} finds it itself`;
  if (s.visibility === "injected") return "Mythra lists it for the agent";
  return "Only when you name it";
}

export const SKILL_ORIGIN: Record<AgentContextSkill["origin"], string> = {
  relay: "Agent Relay",
  user: "Yours",
  project: "Project",
  builtin: "Built in",
};

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Skills grouped by the folder they were found in, folders in first-seen order. */
export function byRoot(skills: readonly AgentContextSkill[]): [string, AgentContextSkill[]][] {
  const groups = new Map<string, AgentContextSkill[]>();
  for (const s of skills) {
    const g = groups.get(s.root);
    if (g) g.push(s);
    else groups.set(s.root, [s]);
  }
  for (const g of groups.values()) g.sort((a, b) => a.name.localeCompare(b.name));
  return [...groups];
}
