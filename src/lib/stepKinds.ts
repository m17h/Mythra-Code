import type { Activity } from "../types";
import { fileEvidence } from "./fileEditPatch";

/**
 * What one recorded step was, in plain words (P8): a kind (which picks the
 * icon), a past-tense verb and its object. Derived from the provider's own
 * tool identity first (`tool`, `workType`), then from legacy titles and
 * JSON details. Unknown tools fall back to generic, honest wording.
 */
export type StepKind =
  | "read" | "search" | "edit" | "create" | "delete" | "command" | "web" | "plan"
  | "agent" | "thought" | "warning" | "compaction" | "other";

export interface StepDescriptor {
  kind: StepKind;
  verb: string;
  /** The thing acted on: a path, a command line, a pattern, a task. */
  object: string;
  /** How to set the object: a path (directory muted), code, or prose. */
  objectStyle: "path" | "code" | "prose";
}

const RUNNING = new Set(["inProgress", "running", "started", "starting", "pending"]);
const FAILED = new Set(["failed", "error", "declined", "cancelled", "interrupted"]);

export const stepRunning = (activity: Activity) => RUNNING.has(activity.status ?? "");
export const stepFailed = (activity: Activity) => FAILED.has(activity.status ?? "");

function legacyInput(activity: Activity): Record<string, unknown> | null {
  const detail = activity.detail?.trim();
  if (!detail?.startsWith("{") || detail.length > 8_000) return null;
  try {
    const value = JSON.parse(detail);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const str = (value: unknown) => typeof value === "string" ? value : "";
const firstLine = (text: string) => text.split("\n").find((line) => line.trim())?.trim() ?? "";
const looksLikePath = (text: string) => /^(?:[~.]?\/|[A-Za-z]:\\)?[\w@.+-]+(?:[\\/][\w@.+ -]+)+$/.test(text.trim()) || /^[\w@.+-]+\.\w{1,8}$/.test(text.trim());

function searchObject(pattern: string, path: string): string {
  if (!pattern) return path;
  return path ? `"${pattern}" in ${path}` : `"${pattern}"`;
}

const cache = new WeakMap<Activity, StepDescriptor>();

export function describeStep(activity: Activity): StepDescriptor {
  const cached = cache.get(activity);
  if (cached) return cached;
  const result = describe(activity);
  cache.set(activity, result);
  return result;
}

function describe(activity: Activity): StepDescriptor {
  const title = activity.title.trim();
  if (activity.kind === "reasoning") return { kind: "thought", verb: "Thought", object: firstLine(activity.detail ?? "").replace(/\*\*|__|`/g, ""), objectStyle: "prose" };
  if (activity.kind === "compaction") return { kind: "compaction", verb: "Compacted", object: activity.detail ? firstLine(activity.detail) : "Context", objectStyle: "prose" };
  if (activity.kind === "warning") return { kind: "warning", verb: "Warning", object: title, objectStyle: "prose" };
  if (activity.kind === "agent") {
    if (activity.agent?.action === "spawn") return { kind: "agent", verb: "Sub-agent", object: activity.agent.task?.trim() || title, objectStyle: "prose" };
    if (/plan|todo/i.test(title)) return { kind: "plan", verb: "Planned", object: title, objectStyle: "prose" };
    return { kind: "agent", verb: "Agent", object: title, objectStyle: "prose" };
  }
  const tool = activity.tool;
  const name = tool?.name.toLowerCase() ?? "";
  if (activity.kind === "file") {
    const evidence = fileEvidence(activity);
    const patches = evidence?.patches;
    const path = evidence?.path || (patches?.length === 1 ? patches[0].path : "") || (looksLikePath(title) ? title : "");
    const many = activity.itemCount && activity.itemCount > 1 ? `${activity.itemCount} files` : "";
    const object = many || path || firstLine(activity.detail ?? "") || title;
    if (/^write$/i.test(evidence?.name ?? "") || (typeof evidence?.content === "string")) return { kind: "create", verb: "Created", object, objectStyle: many ? "prose" : "path" };
    if (/delete|remove/i.test(title)) return { kind: "delete", verb: "Deleted", object, objectStyle: "path" };
    return { kind: "edit", verb: "Edited", object, objectStyle: many ? "prose" : "path" };
  }
  // Commands: the provider's tool identity first, then legacy titles/inputs.
  const input = tool ? null : legacyInput(activity);
  const toolName = name || (title.match(/^(Read|Grep|Glob|WebFetch|WebSearch|Web Search|Web Fetch|TodoWrite)$/i)?.[1].toLowerCase().replace(" ", "") ?? "");
  if (toolName === "read" || (!toolName && activity.workType === "research" && (str(input?.file_path) || looksLikePath(title)))) {
    return { kind: "read", verb: "Read", object: tool?.path || str(input?.file_path) || title, objectStyle: "path" };
  }
  if (toolName === "grep" || toolName === "glob" || (input && str(input.pattern))) {
    return { kind: "search", verb: "Searched", object: searchObject(tool?.pattern || str(input?.pattern), tool?.path || str(input?.path)) || title, objectStyle: "code" };
  }
  if (toolName === "webfetch") return { kind: "web", verb: "Fetched", object: tool?.url || str(input?.url) || firstLine(activity.detail ?? "") || title, objectStyle: "code" };
  if (toolName === "websearch") return { kind: "web", verb: "Searched web", object: tool?.query || str(input?.query) || firstLine(activity.detail ?? "") || title, objectStyle: "prose" };
  if (toolName === "todowrite") return { kind: "plan", verb: "Planned", object: "Updated the task list", objectStyle: "prose" };
  if (/^(?:rg|grep|find|fd)\s/.test(title)) return { kind: "search", verb: "Searched", object: firstLine(title), objectStyle: "code" };
  if (activity.workType === "research" && !looksLikePath(title)) return { kind: "search", verb: "Looked up", object: firstLine(title), objectStyle: "code" };
  if (/\s/.test(title) || activity.workType === "commands" || !tool) return { kind: "command", verb: "Ran", object: firstLine(title), objectStyle: "code" };
  return { kind: "other", verb: "Used", object: title.replace(/([a-z])([A-Z])/g, "$1 $2"), objectStyle: "prose" };
}

/** Exit status when the output reports one ("exit code 1", "Exit status: 2"). */
export function exitCode(activity: Activity): number | null {
  if (activity.projectCheck?.exitCode !== undefined && activity.projectCheck.exitCode !== null) return activity.projectCheck.exitCode;
  const match = /(?:exit(?:ed with)? (?:code|status)[:\s]+)(\d{1,3})\b/i.exec(activity.detail?.slice(-400) ?? "");
  return match ? Number(match[1]) : null;
}
