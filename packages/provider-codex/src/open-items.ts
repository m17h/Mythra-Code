// The items of a Codex turn as they start and complete: which tools are open, which files a change
// names, and what each completed item says.
import type { NormalizedEvent } from "@mythra/provider-kit";
import {
  imageOf,
  isToolItem,
  reasoningSummary,
  SummaryParts,
  toolCompleted,
  toolStarted,
} from "./items.ts";
import { NativeAgents } from "./native-agents.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

export class OpenItems {
  readonly #tools = new Set<string>();
  readonly #files = new Map<string, string[]>();
  readonly #compactions = new Set<string>();
  readonly #agents = new NativeAgents();
  readonly #summaryParts = new SummaryParts();

  /** Whether that tool is running. */
  has(itemId: string): boolean {
    return this.#tools.has(itemId);
  }

  /** The files a file change names (a moved one under both names), for the approval that asks about it. */
  filesOf(itemId: string): string[] | undefined {
    return this.#files.get(itemId);
  }

  // quirk: CODEX-058
  summaryDelta(itemId: string, index: unknown, delta: string): string {
    return this.#summaryParts.delta(itemId, index, delta);
  }

  started(item: JsonObject): NormalizedEvent[] {
    if (str(item.type) === "fileChange") this.#rememberFiles(item);
    return this.#agents.events(item) ?? this.#startTool(item);
  }

  /** `turnId`: the turn it's part of, as far as that's known. */
  completed(item: JsonObject, turnId: string | null): NormalizedEvent[] {
    const itemId = str(item.id);
    const type = str(item.type);
    if (type === "agentMessage") {
      const text = str(item.text) ?? "";
      // Text streams open with an empty item; nothing shows until there is text. quirk: CODEX-036
      return text !== "" && itemId
        ? [{ type: "text.completed", channel: "assistant", itemId, text }]
        : [];
    }
    if (type === "reasoning") {
      if (itemId) this.#summaryParts.done(itemId);
      const text = reasoningSummary(item);
      return text !== "" && itemId
        ? [{ type: "text.completed", channel: "reasoning", itemId, text }]
        : [];
    }
    if (type === "contextCompaction") {
      // Compaction halves may lack an id; one marker per turn. quirk: CODEX-019
      const key = itemId ?? `context-compaction-${turnId ?? "?"}`;
      if (this.#compactions.has(key)) return [];
      this.#compactions.add(key);
      return [
        { type: "diagnostic", level: "info", message: "Codex compacted the conversation context." },
      ];
    }
    const agent = this.#agents.events(item);
    if (agent) return agent;
    if (!isToolItem(item) || !itemId) return [];
    const start = this.#tools.has(itemId) ? [] : this.#startTool(item);
    this.#tools.delete(itemId);
    const image = imageOf(item);
    return [...start, ...(image ? [image] : []), toolCompleted(item)];
  }

  /** The open tools, cancelled: nothing completes them any more. */
  closeTools(): NormalizedEvent[] {
    const out: NormalizedEvent[] = [...this.#tools].map((itemId) => ({
      type: "tool.completed",
      itemId,
      status: "cancelled",
    }));
    this.#tools.clear();
    return out;
  }

  /** The turn ends with `end`: what is still open settles before it. */
  close(end: NormalizedEvent[]): NormalizedEvent[] {
    const out = [...this.#agents.close(end), ...this.closeTools()];
    this.#summaryParts.done();
    return out;
  }

  #startTool(item: JsonObject): NormalizedEvent[] {
    if (!isToolItem(item)) return [];
    const e = toolStarted(item);
    if (this.#tools.has(e.itemId)) return [];
    this.#tools.add(e.itemId);
    return [e];
  }

  #rememberFiles(item: JsonObject): void {
    const id = str(item.id);
    const changes = Array.isArray(item.changes) ? item.changes.filter(isObject) : [];
    if (id)
      this.#files.set(
        id,
        changes.flatMap((c) => {
          const to = isObject(c.kind) ? c.kind.move_path : undefined;
          return [c.path, to].filter((p) => typeof p === "string");
        }),
      );
  }
}
