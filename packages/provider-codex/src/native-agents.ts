// Codex's own sub-agents, should one start in spite of Mythra's pins (CODEX-006): each gets one row
// in the thread that lasts as long as it works, so what runs is always shown.
// quirk: CODEX-073
import type { NormalizedEvent } from "@mythra/provider-kit";
import { type JsonObject, str } from "./wire.ts";

/** `/root/count_files` → `count files`: the name the model gave it. */
function nameOf(item: JsonObject): string {
  const last = (str(item.agentPath) ?? "").split("/").pop()?.replace(/_/g, " ").trim();
  return last || "Codex sub-agent";
}

export class NativeAgents {
  /** The rows of agents at work, by the agent's own thread id. */
  readonly #rows = new Map<string, string>();

  /**
   * What an activity item means for the rows, or null for any other item. Codex reports "started"
   * as an item that is over at once, and the agent's end as another item.
   */
  events(item: JsonObject): NormalizedEvent[] | null {
    if (item.type !== "subAgentActivity") return null;
    const agent = str(item.agentThreadId);
    const itemId = str(item.id);
    if (!agent || !itemId) return [];
    const row = this.#rows.get(agent);
    if (item.kind === "started") {
      if (row) return [];
      this.#rows.set(agent, itemId);
      const description = nameOf(item);
      const model = str(item.model);
      return [
        {
          type: "tool.started",
          itemId,
          tool: "subagent",
          title: description,
          subagent: { description, ...(model ? { model } : {}) },
        },
      ];
    }
    if (!row || (item.kind !== "completed" && item.kind !== "interrupted")) return [];
    this.#rows.delete(agent);
    const status = item.kind === "completed" ? "done" : "cancelled";
    return [{ type: "tool.completed", itemId: row, status }];
  }

  /** The turn is over, and its rows with it: after a completed turn nothing went wrong with them. */
  close(end: NormalizedEvent[]): NormalizedEvent[] {
    const ok = end.some((e) => e.type === "turn.ended" && e.status === "completed");
    const out = [...this.#rows.values()].map(
      (itemId): NormalizedEvent => ({
        type: "tool.completed",
        itemId,
        status: ok ? "done" : "cancelled",
      }),
    );
    this.#rows.clear();
    return out;
  }
}
