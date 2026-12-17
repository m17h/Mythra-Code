import { latestCompactActivity, type CompactWorkEntry, type CompactWorkState } from "../lib/compactActivity";

export type ActivityStatusCategory =
  | "research" | "files" | "commands" | "thinking" | "writing" | "agents" | "compaction" | "approval" | "working";

export interface LiveActivityDescriptor {
  category: ActivityStatusCategory;
  label: string;
  /** Generic waiting with no concrete operation to name. */
  playful: boolean;
  /** The concrete step in progress (a command line, a file), from the provider's own event. */
  detail?: string;
}

/** Calm, plain verbs for the live line. */
const LIVE_VERBS: Record<string, string> = { research: "Reading", files: "Editing", commands: "Running", thinking: "Thinking" };

function liveDetail(activity: { kind: string; title: string }): string | undefined {
  if (activity.kind !== "command" && activity.kind !== "file") return undefined;
  const line = activity.title.split("\n").find((part) => part.trim())?.trim() ?? "";
  if (!line) return undefined;
  return line.length > 96 ? `${line.slice(0, 95)}…` : line;
}

/** Longest thought shown on the live line; the row clips anything wider. */
const THOUGHT_CHARS = 88;

/**
 * The model's latest thought for the live line: its newest paragraph with
 * Markdown emphasis removed. A long paragraph shows its newest words, so the
 * line keeps moving while the model thinks. The full text stays in the
 * run's details.
 */
export function liveThought(detail: string | undefined): string | undefined {
  const paragraphs = (detail ?? "").split(/\n+/)
    .map((part) => part.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*]\s+)/, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const latest = paragraphs.at(-1);
  if (!latest) return undefined;
  if (latest.length <= THOUGHT_CHARS) return latest;
  const tail = latest.slice(-THOUGHT_CHARS);
  const space = tail.indexOf(" ");
  return `…${space > 0 && space < 24 ? tail.slice(space + 1) : tail}`;
}

/**
 * The live work row's line for an active run. Concrete operations always win;
 * a trusted final channel reads as "Writing response" without exposing its
 * text in chat. Nothing here guesses from arbitrary titles or prose.
 */
export function describeLiveActivity(
  entries: readonly CompactWorkEntry[],
  options: { awaiting?: "approval" | "input" | null; activeTurnId?: string } = {},
): LiveActivityDescriptor {
  // Blocked runs never borrow progress language or playful phrases.
  if (options.awaiting === "approval") return { category: "approval", label: "Waiting for approval", playful: false };
  if (options.awaiting === "input") return { category: "approval", label: "Waiting for your answer", playful: false };
  const latest = latestCompactActivity(entries, { activeTurnId: options.activeTurnId });
  const activity = latest.activity;
  if (activity) {
    if (activity.kind === "compaction") return { category: "compaction", label: "Compacting context", playful: false };
    if (activity.kind === "agent" && !activity.workType) return { category: "agents", label: "Coordinating agents", playful: false };
    // A remote host's shortened thought carries its own newest text.
    if (activity.kind === "reasoning") return { category: "thinking", label: "Thinking", playful: !activity.detail, detail: liveThought(activity.thought ?? activity.detail) };
    return { category: latest.category, label: LIVE_VERBS[latest.category] ?? latest.label, playful: false, detail: liveDetail(activity) };
  }
  const last = entries.at(-1);
  if (last?.kind === "message" && last.value.role === "assistant" && last.value.streaming) {
    return last.value.phase === "final"
      ? { category: "writing", label: "Writing response", playful: false }
      : { category: "working", label: "Working", playful: false };
  }
  const started = entries.some((entry) => entry.kind !== "message" || entry.value.role === "assistant");
  return started
    ? { category: "working", label: "Working", playful: true }
    : { category: "thinking", label: "Thinking", playful: true };
}

/** Settled outcome names, for the Activity window and accessible labels. */
export const SETTLED_ACTIVITY_LABELS: Record<Exclude<CompactWorkState, "running">, string> = {
  completed: "Work completed",
  failed: "Run failed",
  partial: "Partly done",
  interrupted: "Stopped",
  unknown: "Activity",
};

/**
 * The provider went idle without confirming the turn ended. Truthful either
 * way: no running animation, and no claim that the work completed.
 */
export const UNCONFIRMED_ACTIVITY_LABEL = "Ended without confirmation";
