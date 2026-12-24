// One Claude turn as the parser follows it, and what its frames say about it.
import type { NormalizedEvent, TokenUsage } from "@mythra/provider-kit";
import { ItemMapper } from "./items.ts";
import { classifyFailure, type FailureContext } from "./usage.ts";

type Rec = Record<string, unknown>;

type CommandState = "queued" | "started" | "done";

export interface TurnState {
  prompt: string;
  commands: Map<string, CommandState>;
  steers: Set<string>;
  started: boolean;
  stop: boolean;
  result: Rec | null;
  usage: TokenUsage | null;
  /** Running background local agents; each holds the parent's result.
   * quirk: CLAUDE-037 */
  agents: Set<string>;
  /** The result was held for agents: the parent resumes by itself, so wait for its next result. */
  awaitingWake: boolean;
  /** Claude is at a request to its model, at the tools that asked for, or at compacting. */
  working: boolean | "compacting";
  items: ItemMapper;
  failure: FailureContext;
}

export const newTurn = (prompt: string): TurnState => ({
  prompt,
  commands: new Map([[prompt, "queued"]]),
  steers: new Set(),
  started: false,
  stop: false,
  result: null,
  usage: null,
  agents: new Set(),
  awaitingWake: false,
  working: false,
  items: new ItemMapper(),
  failure: { assistantError: null, rejected: false, rejectedResetsAt: null },
});

export const allDone = (t: TurnState): boolean =>
  [...t.commands.values()].every((s) => s === "done");

/**
 * Claude finished every command of the run but wrote no `result`: a quiet spell then ends the
 * turn as completed, never the missing envelope itself.
 * quirk: CLAUDE-017
 */
export const missingResult = (t: TurnState): boolean =>
  !t.result && !t.stop && t.started && allDone(t);

/**
 * Whether Claude is still at work after this frame. A command can run for minutes without a word, so
 * silence says nothing until the model has finished its answer. A sub-agent's frames aren't the parent's.
 * quirk: CLAUDE-010
 */
export function stillWorking(t: TurnState, f: Rec): TurnState["working"] {
  if (f.type === "result") return false;
  if (f.type === "system" && f.subtype === "status") {
    if (f.status === "requesting") return true;
    if (f.status === "compacting") return t.working || "compacting";
    return t.working === true;
  }
  if (f.parent_tool_use_id) return t.working;
  if (f.type === "assistant") return true;
  if (f.type !== "stream_event") return t.working;
  const event = f.event as { type?: unknown; delta?: { stop_reason?: unknown } } | undefined;
  if (event?.type === "message_start") return true;
  const stop = event?.type === "message_delta" ? event.delta?.stop_reason : undefined;
  return typeof stop === "string" ? stop === "tool_use" : t.working;
}

/** Whether a frame that comes between runs is work Claude started. quirk: CLAUDE-019 */
export function isWork(f: Rec): boolean {
  return (
    f.type === "assistant" ||
    f.type === "stream_event" ||
    f.type === "result" ||
    (f.type === "command_lifecycle" && (f.state === "queued" || f.state === "started")) ||
    (f.type === "system" && f.subtype === "status" && f.status !== null)
  );
}

/** What the turn ends with, from the result it holds (or none). */
export function endEvents(t: TurnState): NormalizedEvent[] {
  const r = t.result ?? {};
  const out: NormalizedEvent[] = [];
  if (t.usage) out.push({ type: "usage", usage: t.usage });
  const missing = !t.result && !t.stop;
  if (missing) {
    out.push({
      type: "diagnostic",
      level: "warn",
      message: "Claude Code ended the run without a result.",
    });
  }
  const ok = missing || (r.subtype === "success" && r.is_error !== true);
  // A tool with no result when the run ends finished with it.
  const status = t.stop ? "cancelled" : ok ? "done" : "failed";
  for (const itemId of t.items.unfinished()) out.push({ type: "tool.completed", itemId, status });
  if (ok) out.push({ type: "turn.ended", status: "completed" });
  else if (t.stop) out.push({ type: "turn.ended", status: "interrupted" });
  else out.push({ type: "turn.ended", status: "failed", error: classifyFailure(r, t.failure) });
  return out;
}
