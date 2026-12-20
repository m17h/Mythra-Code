// Claude's message content as normalized items: streamed text and thinking, assistant envelopes,
// tool calls and their results. One mapper per turn.
import type { NormalizedEvent } from "@mythra/provider-kit";
import { toolKind } from "./permissions.ts";

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const MAX_SUMMARY = 300;

function clip(s: string): string {
  const one = s.trim().replace(/\s+/g, " ");
  return one.length > MAX_SUMMARY ? `${one.slice(0, MAX_SUMMARY - 1)}…` : one;
}

/** A tool result's text: the string itself, or its text blocks joined (images are skipped). */
function text(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(obj)
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n");
}

export class ItemMapper {
  /** Content blocks seen per message id (CLAUDE-025). */
  readonly #blocks = new Map<string, number>();
  readonly #tools = new Set<string>();
  /** Tool name and row title per root tool call, for the images its result carries. */
  readonly #toolNames = new Map<string, { name: string; title: string }>();
  readonly #finished = new Set<string>();
  /** Tool calls that run a shell command (Bash, PowerShell): their result text is their output. */
  readonly #commands = new Set<string>();
  #streamMsg: string | null = null;

  /**
   * A partial-message event. Only the root stream is the answer; a native sub-agent's stream shares
   * it and is routed by `parent_tool_use_id`.
   * quirk: CLAUDE-027, CLAUDE-036
   */
  stream(frame: Rec): NormalizedEvent[] {
    if (frame.parent_tool_use_id) return [];
    const ev = obj(frame.event);
    if (ev.type === "message_start") {
      this.#streamMsg = str(obj(ev.message).id) ?? null;
      return [];
    }
    if (ev.type !== "content_block_delta") return [];
    const msg = str(frame.api_message_id) ?? this.#streamMsg;
    if (!msg) return [];
    const delta = obj(ev.delta);
    const itemId = `${msg}:${typeof ev.index === "number" ? ev.index : 0}`;
    if (delta.type === "text_delta" && str(delta.text)) {
      return [{ type: "text.delta", channel: "assistant", itemId, delta: delta.text as string }];
    }
    if (delta.type === "thinking_delta" && str(delta.thinking)) {
      return [
        { type: "text.delta", channel: "reasoning", itemId, delta: delta.thinking as string },
      ];
    }
    return [];
  }

  /**
   * An assistant envelope. The CLI sends one envelope per content block, all under one message id;
   * a single-block envelope appends, a multi-block envelope is the message so far.
   * quirk: CLAUDE-025, CLAUDE-036
   */
  assistant(frame: Rec): NormalizedEvent[] {
    const message = obj(frame.message);
    const id = str(message.id) ?? str(frame.uuid) ?? "message";
    const content = Array.isArray(message.content) ? message.content.map(obj) : [];
    const parent = str(frame.parent_tool_use_id) ?? null;
    let first = 0;
    if (content.length === 1) {
      first = this.#blocks.get(id) ?? 0;
      this.#blocks.set(id, first + 1);
    } else {
      this.#blocks.set(id, content.length);
    }
    const out: NormalizedEvent[] = [];
    content.forEach((block, i) => {
      const itemId = `${id}:${first + i}`;
      if (block.type === "tool_use") {
        out.push(...this.#toolStarted(block, parent));
        return;
      }
      if (parent !== null) {
        // A child's words belong to its sub-agent row, never to the root answer.
        const text = str(block.text);
        if (block.type === "text" && text?.trim() && this.#tools.has(parent)) {
          out.push({ type: "tool.updated", itemId: parent, summary: clip(text) });
        }
        return;
      }
      if (block.type === "text" && str(block.text)) {
        out.push({
          type: "text.completed",
          channel: "assistant",
          itemId,
          text: block.text as string,
        });
      } else if (block.type === "thinking" && str(block.thinking)?.trim()) {
        // A block with no text creates no reasoning row.
        // quirk: CLAUDE-026
        out.push({
          type: "text.completed",
          channel: "reasoning",
          itemId,
          text: block.thinking as string,
        });
      }
    });
    return out;
  }

  /** Tool results in a user message. A tool stopped by our Stop is `cancelled`. */
  toolResults(frame: Rec, stopping: boolean): NormalizedEvent[] {
    const content = obj(frame.message).content;
    if (!Array.isArray(content)) return [];
    const out: NormalizedEvent[] = [];
    for (const block of content.map(obj)) {
      if (block.type !== "tool_result") continue;
      const id = str(block.tool_use_id);
      if (!id || !this.#tools.has(id) || this.#finished.has(id)) continue;
      this.#finished.add(id);
      const failed = block.is_error === true;
      if (!failed && !frame.parent_tool_use_id) out.push(...this.#images(id, block.content));
      // A command's output exists only here, whole, once it ended. quirk: CLAUDE-072
      const output = this.#commands.has(id) && !(failed && stopping) ? text(block.content) : "";
      if (output) out.push({ type: "tool.updated", itemId: id, output });
      out.push({
        type: "tool.completed",
        itemId: id,
        status: failed ? (stopping ? "cancelled" : "failed") : "done",
      });
    }
    return out;
  }

  /**
   * Base64 image blocks in a root tool result (Read of an image file, a browser tool's
   * screenshot). A native sub-agent's images stay in its own transcript, like its words.
   * quirk: CLAUDE-071
   */
  #images(toolId: string, content: unknown): NormalizedEvent[] {
    if (!Array.isArray(content)) return [];
    const tool = this.#toolNames.get(toolId);
    // Mythra's own tools never return pictures: mythra_show already made its item.
    if (!tool || tool.name.startsWith("mcp__mythra__")) return [];
    const source = /screenshot/i.test(tool.name) ? "screenshot" : "toolResult";
    const out: NormalizedEvent[] = [];
    content.map(obj).forEach((block, i) => {
      const src = obj(block.source);
      const data = str(src.data);
      if (block.type !== "image" || src.type !== "base64" || !data) return;
      const mime = str(src.media_type);
      out.push({
        type: "image",
        itemId: `${toolId}:image:${i}`,
        source,
        image: { kind: "base64", data, ...(mime ? { mime } : {}) },
        toolItemId: toolId,
        alt: tool.title,
      });
    });
    return out;
  }

  /** Progress of a task tied to a tool call (a sub-agent's summary, a shell's description). */
  progress(frame: Rec): NormalizedEvent[] {
    const id = str(frame.tool_use_id);
    const summary = str(frame.summary) ?? str(frame.description);
    if (!id || !summary || !this.#tools.has(id) || this.#finished.has(id)) return [];
    return [{ type: "tool.updated", itemId: id, summary: clip(summary) }];
  }

  /** Tools still open when the turn ends; they finished with it. */
  unfinished(): string[] {
    return [...this.#tools].filter((id) => !this.#finished.has(id));
  }

  #toolStarted(block: Rec, parent: string | null): NormalizedEvent[] {
    const id = str(block.id);
    const name = str(block.name) ?? "tool";
    if (!id || this.#tools.has(id)) return [];
    this.#tools.add(id);
    const input = obj(block.input);
    const kind = toolKind(name);
    const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
    const command = str(input.command);
    const description = str(input.description);
    const mcp = name.startsWith("mcp__") ? name.split("__") : null;
    const title =
      kind === "command"
        ? (description ?? command ?? name)
        : kind === "subagent"
          ? (description ?? "Sub-agent")
          : kind === "search"
            ? `${name} ${str(input.pattern) ?? str(input.query) ?? ""}`.trim()
            : kind === "web"
              ? `${name} ${str(input.url) ?? str(input.query) ?? ""}`.trim()
              : path
                ? `${name} ${path}`
                : name;
    if (parent === null) this.#toolNames.set(id, { name, title: clip(title) });
    if (kind === "command" && command) this.#commands.add(id);
    return [
      {
        type: "tool.started",
        itemId: id,
        tool: kind,
        title: clip(title),
        ...(parent !== null && this.#tools.has(parent) && parent !== id
          ? { parentItemId: parent }
          : {}),
        ...(command ? { command: { cmd: command } } : {}),
        ...(path ? { paths: [path] } : {}),
        ...(mcp && mcp.length >= 3
          ? { mcp: { server: mcp[1] ?? "", tool: mcp.slice(2).join("__") } }
          : {}),
        ...(kind === "subagent"
          ? {
              subagent: {
                description: description ?? str(input.prompt)?.slice(0, 200) ?? "Sub-agent",
                ...(str(input.subagent_type) ? { agentType: input.subagent_type as string } : {}),
                ...(str(input.model) ? { model: input.model as string } : {}),
              },
            }
          : {}),
      },
    ];
  }
}
