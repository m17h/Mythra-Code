// ACP `session/update` payloads as normalized tool and plan events. Pure functions; the parser
// owns ordering and turn state.
import type { ToolKind } from "@mythra/protocol";
import type { EventOf, NormalizedEvent } from "@mythra/provider-kit";
import { commandOfTitle, plainTitle } from "./permissions.ts";
import { arr, isObject, type JsonObject, str } from "./wire.ts";

/** Text of a content block (`{ type: "text", text }`), or undefined for any other kind. */
export function blockText(content: unknown): string | undefined {
  return isObject(content) && content.type === "text" ? str(content.text) : undefined;
}

function paths(update: JsonObject, input: JsonObject): string[] {
  const out = new Set<string>();
  const direct = str(input.path);
  if (direct) out.add(direct);
  for (const l of arr(update.locations))
    if (isObject(l) && typeof l.path === "string") out.add(l.path);
  for (const c of arr(update.content))
    if (isObject(c) && c.type === "diff" && typeof c.path === "string") out.add(c.path);
  return [...out];
}

/** The MCP server and tool a call names, from Cursor's `rawInput`. */
export function mcpOf(update: JsonObject): { server: string; tool: string } | null {
  const input = isObject(update.rawInput) ? update.rawInput : {};
  const server = str(input.providerIdentifier);
  const tool = str(input.toolName);
  return server && tool ? { server, tool } : null;
}

function kindOf(acpKind: string): ToolKind {
  switch (acpKind) {
    case "execute":
      return "command";
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "read":
      return "read";
    case "search":
      return "search";
    case "fetch":
      return "web";
    default:
      return "other";
  }
}

/** A new `tool_call` as `tool.started`. Mythra's own MCP tools are `mythra`. */
export function toolStarted(
  update: JsonObject,
  mythraServers: ReadonlySet<string>,
): EventOf<"tool.started"> {
  const itemId = str(update.toolCallId) ?? "tool";
  const raw = str(update.title) ?? "Tool";
  const title = plainTitle(raw);
  const input = isObject(update.rawInput) ? update.rawInput : {};
  const mcp = mcpOf(update);
  const found = paths(update, input);
  const base = {
    type: "tool.started" as const,
    itemId,
    title,
    ...(found.length ? { paths: found } : {}),
  };
  if (mcp) return { ...base, tool: mythraServers.has(mcp.server) ? "mythra" : "mcp", mcp };
  if (input._toolName === "task") {
    const agentType = str(input.subagentType);
    return {
      ...base,
      tool: "subagent",
      subagent: {
        description: str(input.description) ?? title.replace(/^Task: /, ""),
        ...(agentType ? { agentType } : {}),
      },
    };
  }
  const acpKind = str(update.kind) ?? "other";
  if (acpKind === "execute") {
    const cmd = str(input.command) ?? commandOfTitle(raw) ?? title;
    return { ...base, tool: "command", command: { cmd } };
  }
  return { ...base, tool: kindOf(acpKind) };
}

/**
 * A `tool_call_update` as output and, once it's finished, `tool.completed`. Cursor reports a
 * finished call as `completed` either way: a failure shows in `rawOutput` (`error`, or a shell's
 * non-zero `exitCode`).
 * quirk: CURSOR-022
 */
export function toolUpdated(update: JsonObject): NormalizedEvent[] {
  const itemId = str(update.toolCallId) ?? "tool";
  const status = str(update.status);
  const out = isObject(update.rawOutput) ? update.rawOutput : {};
  const events: NormalizedEvent[] = [];
  const text = [str(out.stdout), str(out.stderr)]
    .filter((s) => s !== undefined && s !== "")
    .join("\n");
  const progress = arr(update.content)
    .flatMap((c) => (isObject(c) && c.type === "content" ? [blockText(c.content) ?? ""] : []))
    .filter(Boolean)
    .join("\n");
  if (text) events.push({ type: "tool.updated", itemId, output: text });
  else if (progress) events.push({ type: "tool.updated", itemId, summary: progress.slice(0, 500) });
  if (status !== "completed" && status !== "failed") return events;
  const exitCode =
    typeof out.exitCode === "number" && Number.isInteger(out.exitCode) ? out.exitCode : undefined;
  const error = str(out.error);
  const failed =
    status === "failed" || error !== undefined || (exitCode !== undefined && exitCode !== 0);
  events.push({
    type: "tool.completed",
    itemId,
    status: failed ? "failed" : "done",
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(error ? { summary: error.slice(0, 500) } : {}),
  });
  return events;
}

export function planUpdated(update: JsonObject): EventOf<"plan.updated"> {
  return {
    type: "plan.updated",
    steps: arr(update.entries).flatMap((e) => {
      if (!isObject(e)) return [];
      const status =
        e.status === "completed"
          ? "completed"
          : e.status === "in_progress"
            ? "inProgress"
            : "pending";
      return [{ text: str(e.content) ?? "", status }];
    }),
  };
}
