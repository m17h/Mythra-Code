// Sub-agents Cursor starts by itself. Its ACP server has no way to turn its Task tool off, so each
// one gets a row for as long as Cursor says it works: what runs is always shown.
// quirk: CURSOR-025, CURSOR-026
import type { EventOf, NormalizedEvent } from "@mythra/provider-kit";
import { isObject, type JsonObject, str } from "./wire.ts";

/** What Cursor calls a sub-agent, when it has said so by the time it announces one. */
export function agentFields(
  input: JsonObject,
): Pick<EventOf<"tool.started">, "tool" | "title" | "subagent"> {
  const description = str(input.description)?.trim() || "Cursor sub-agent";
  const kind = input.subagentType;
  // A message on the wire: `{ explore: {} }`, or `{ custom: { name } }` for one from a file.
  const custom = isObject(kind) && isObject(kind.custom) ? str(kind.custom.name) : undefined;
  const agentType = custom ?? (isObject(kind) ? Object.keys(kind)[0] : str(kind));
  return {
    tool: "subagent",
    title: description,
    subagent: { description, ...(agentType ? { agentType } : {}) },
  };
}

export class NativeAgents {
  /** Agents still at work after their call returned: only the turn's end closes their rows. */
  readonly #background = new Set<string>();
  /**
   * Cursor was left with something in the background. It never says when that ends, so this holds
   * for as long as the process lives.
   * quirk: CURSOR-029
   */
  leftWork = false;

  /** A call's update, without the "completed" that only says a background agent was launched. */
  update(update: JsonObject, events: NormalizedEvent[]): NormalizedEvent[] {
    const out = isObject(update.rawOutput) ? update.rawOutput : {};
    if (out.isBackground !== true) return events;
    this.leftWork = true;
    return events.filter((e) => {
      if (e.type !== "tool.completed" || e.status !== "done") return true;
      this.#background.add(e.itemId);
      return false;
    });
  }

  /** How a row still open at the turn's end closes; nothing went wrong with one in the background. */
  endStatus(itemId: string, turnCompleted: boolean): "done" | "cancelled" {
    return turnCompleted && this.#background.has(itemId) ? "done" : "cancelled";
  }

  reset(): void {
    this.#background.clear();
  }
}
