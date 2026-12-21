// Claude Code's session logs: `<config>/projects/<folder>/<session>.jsonl`, sub-agents under
// `<session>/subagents/`. Each content block of an assistant message is its own line, and every one
// carries that request's usage, so one request appears several times, and again in a resumed
// session's file. The request is keyed by its message and request ids and counted once.
//
// quirk: CLAUDE-078
//
// Worker-loadable: Node built-ins and relative imports only.
import { count, keyId, text, type UsageEvent } from "./events.ts";

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;

/**
 * Byte strings every counted line contains. A JSON string value escapes its quotes, so these only
 * match the log's own structure, never text quoted inside a message.
 */
export const CLAUDE_MARKERS: readonly string[] = ['"usage":{', '"type":"assistant"'];

/** The request one parsed line records, or null when the line counts nothing. */
export function claudeEvent(json: unknown): UsageEvent | null {
  const line = obj(json);
  if (line?.type !== "assistant") return null;
  const message = obj(line.message);
  const usage = obj(message?.usage);
  const model = text(message?.model);
  // `<synthetic>` marks a message Claude Code wrote itself (an error or a stop), not a request.
  if (!message || !usage || !model || model === "<synthetic>") return null;
  const at = Date.parse(String(line.timestamp));
  const messageId = text(message.id);
  const uuid = text(line.uuid);
  if (!Number.isFinite(at) || (!messageId && !uuid)) return null;
  const key = messageId
    ? `claude:${messageId}:${text(line.requestId) ?? ""}`
    : `claude:line:${uuid ?? ""}`;
  const written = count(usage.cache_creation_input_tokens);
  const long = Math.min(count(obj(usage.cache_creation)?.ephemeral_1h_input_tokens), written);
  const output = count(usage.output_tokens);
  return {
    id: keyId(key),
    at,
    provider: "claude",
    model,
    folder: text(line.cwd),
    session: text(line.sessionId),
    input: count(usage.input_tokens),
    output,
    cacheRead: count(usage.cache_read_input_tokens),
    cacheWrite: written - long,
    cacheWriteLong: long,
    reasoning: Math.min(count(obj(usage.output_tokens_details)?.thinking_tokens), output),
  };
}
