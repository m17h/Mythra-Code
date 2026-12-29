// Codex thread items to normalized tool events. Messages and reasoning are text, handled by the
// parser; every other item that does something becomes a tool.
import { stripVTControlCharacters } from "node:util";
import {
  type EventOf,
  type NormalizedEvent,
  ProviderError,
  type TurnFailure,
} from "@mythra/provider-kit";
import { typedCommand } from "./command.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

type ToolStarted = EventOf<"tool.started">;
type ToolCompleted = EventOf<"tool.completed">;

const TEXT_ITEMS = new Set(["agentMessage", "reasoning", "userMessage", "hookPrompt", "plan"]);
const SILENT_ITEMS = new Set([
  "enteredReviewMode",
  "exitedReviewMode",
  "contextCompaction",
  "functionCallOutput",
]);

export function isToolItem(item: JsonObject): boolean {
  const type = str(item.type) ?? "";
  return !TEXT_ITEMS.has(type) && !SILENT_ITEMS.has(type);
}

const firstLine = (s: string, max = 120) => {
  const line = s.split(/\r?\n/)[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function changedPaths(item: JsonObject): string[] {
  return Array.isArray(item.changes)
    ? item.changes.flatMap((c) => (isObject(c) && typeof c.path === "string" ? [c.path] : []))
    : [];
}

/** What the agent asked to run, without the shell wrapper Codex adds (from `commandActions`). */
export function displayCommand(o: JsonObject): string {
  const actions = Array.isArray(o.commandActions) ? o.commandActions.filter(isObject) : [];
  const inner = actions.map((a) => str(a.command)).filter((c): c is string => !!c);
  return inner.length > 0 ? inner.join(" && ") : typedCommand(str(o.command) ?? "");
}

/** `tool.started` for a tool item. */
export function toolStarted(item: JsonObject): ToolStarted {
  const itemId = str(item.id) ?? "item";
  const type = str(item.type) ?? "unknown";
  switch (type) {
    case "commandExecution": {
      // As typed, not as Codex quotes it for a POSIX shell (quirk: CODEX-059).
      const cmd = typedCommand(str(item.command) ?? "");
      const actions = Array.isArray(item.commandActions) ? item.commandActions : [];
      const kinds = new Set(actions.map((a) => (isObject(a) ? str(a.type) : undefined)));
      const tool =
        kinds.size === 1 && (kinds.has("read") || kinds.has("listFiles"))
          ? "read"
          : kinds.size === 1 && kinds.has("search")
            ? "search"
            : "command";
      const cwd = str(item.cwd);
      return {
        type: "tool.started",
        itemId,
        tool,
        title: firstLine(displayCommand(item)) || "Command",
        command: cwd === undefined ? { cmd } : { cmd, cwd },
      };
    }
    case "fileChange": {
      const paths = changedPaths(item);
      const title = paths.length === 1 ? `Edit ${paths[0]}` : `Edit ${paths.length} files`;
      return { type: "tool.started", itemId, tool: "edit", title, paths };
    }
    case "mcpToolCall": {
      const server = str(item.server) ?? "mcp";
      const tool = str(item.tool) ?? "tool";
      return {
        type: "tool.started",
        itemId,
        tool: server === "mythra" ? "mythra" : "mcp",
        title: `${server}: ${tool}`,
        mcp: { server, tool },
      };
    }
    case "webSearch":
      return { type: "tool.started", itemId, tool: "web", title: str(item.query) ?? "Web search" };
    case "imageView":
      return {
        type: "tool.started",
        itemId,
        tool: "read",
        title: `View ${str(item.path) ?? "image"}`,
      };
    case "imageGeneration":
      return { type: "tool.started", itemId, tool: "other", title: "Generate image" };
    // Codex's older way to run sub-agents: only the call that starts one is an agent's row.
    // quirk: CODEX-073
    case "collabAgentToolCall":
      if (item.tool !== "spawnAgent") {
        return {
          type: "tool.started",
          itemId,
          tool: "other",
          title: str(item.tool) ?? "Sub-agent",
        };
      }
      return {
        type: "tool.started",
        itemId,
        tool: "subagent",
        title: "Codex sub-agent",
        subagent: { description: firstLine(str(item.prompt) ?? "Codex sub-agent") },
      };
    case "dynamicToolCall":
      return { type: "tool.started", itemId, tool: "other", title: str(item.tool) ?? "Tool" };
    default:
      return { type: "tool.started", itemId, tool: "other", title: type };
  }
}

/** `tool.completed` for a finished tool item. */
export function toolCompleted(item: JsonObject): ToolCompleted {
  const itemId = str(item.id) ?? "item";
  const status = str(item.status) ?? "completed";
  const mapped: ToolCompleted["status"] =
    status === "failed" ? "failed" : status === "declined" ? "cancelled" : "done";
  const out: ToolCompleted = { type: "tool.completed", itemId, status: mapped };
  if (typeof item.exitCode === "number" && Number.isInteger(item.exitCode)) {
    out.exitCode = item.exitCode;
    if (item.exitCode !== 0 && mapped === "done") out.status = "failed";
  }
  if (isObject(item.error) && typeof item.error.message === "string") {
    out.summary = firstLine(item.error.message, 300);
  }
  return out;
}

/**
 * The picture a finished image item carries. `imageView` names a file the agent looked at (the
 * engine reads it, and only inside the checkout); `imageGeneration` carries the image as base64
 * in `result`, or only a `fileId` (nothing to show). A failed generation shows nothing.
 * quirk: CODEX-052
 */
export function imageOf(item: JsonObject): EventOf<"image"> | null {
  const itemId = str(item.id);
  if (!itemId) return null;
  if (item.type === "imageView") {
    const path = str(item.path);
    return path ? { type: "image", itemId, source: "file", image: { kind: "path", path } } : null;
  }
  if (item.type !== "imageGeneration" || item.failure || str(item.status) === "failed") return null;
  const raw = str(item.result);
  if (!raw) return null;
  // A data URL or bare base64; the engine checks the bytes either way.
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(raw);
  const prompt = str(item.revisedPrompt);
  return {
    type: "image",
    itemId,
    source: "generated",
    image: m
      ? { kind: "base64", data: m[2] ?? "", mime: m[1] ?? "" }
      : { kind: "base64", data: raw },
    toolItemId: itemId,
    ...(prompt ? { caption: prompt } : {}),
  };
}

/** Text of a finished reasoning item: its summary parts. */
export function reasoningSummary(item: JsonObject): string {
  return Array.isArray(item.summary)
    ? item.summary.filter((s) => typeof s === "string").join("\n\n")
    : "";
}

/**
 * Reasoning summary deltas, each new part (`summaryIndex`) starting its own paragraph, as the
 * finished item joins them; without this the parts ran together until the item completed.
 * quirk: CODEX-058
 */
export class SummaryParts {
  readonly #part = new Map<string, number>();

  delta(itemId: string, index: unknown, delta: string): string {
    if (typeof index !== "number") return delta;
    const last = this.#part.get(itemId);
    this.#part.set(itemId, index);
    return last !== undefined && index > last ? `\n\n${delta}` : delta;
  }

  /** The item finished, or (no id) the turn did. */
  done(itemId?: string): void {
    if (itemId === undefined) this.#part.clear();
    else this.#part.delete(itemId);
  }
}

/**
 * Codex's own words for a sign-in it can't use any more ("Your access token could not be refreshed
 * because your refresh token was already used. Please log out and sign in again."), which can come
 * without a code. quirk: CODEX-085
 */
const SIGNED_OUT_TEXT =
  /access token could not be refreshed|please (?:log out and )?sign in again|^unexpected status 401\b/i;

/** Classifies a failed turn's error; `other` is the kind of one Codex gives no known code. */
export function turnFailure(
  error: unknown,
  fallback: string,
  other: TurnFailure["kind"] = "unknown",
): TurnFailure {
  const e = isObject(error) ? error : {};
  const message = str(e.message) ?? fallback;
  const info = e.codexErrorInfo;
  const code = typeof info === "string" ? info : isObject(info) ? (Object.keys(info)[0] ?? "") : "";
  // A request refused with a 401 names how it was sent instead, with the HTTP status inside.
  const detail = isObject(info) ? info[code] : undefined;
  const refused = isObject(detail) && detail.httpStatusCode === 401;
  const kind: TurnFailure["kind"] = /usageLimit|SpendLimit|sessionBudget|rateLimitExceeded/.test(
    code,
  )
    ? "usageLimit"
    : code === "unauthorized" || refused || SIGNED_OUT_TEXT.test(message)
      ? "auth"
      : other;
  return { kind, message };
}

/**
 * A failed `thread/start` caused by the user's own Codex config (a reserved provider id such as
 * `openai` defined again fails the whole load) is reported as their config's error, not Mythra's.
 * quirk: CODEX-025
 */
export function describeStartFailure(message: string): string {
  return /config|toml|model_providers|reserved/i.test(message)
    ? `Codex couldn't load your config.toml: ${message}`
    : message;
}

/** Why a turn ended with its process: Codex's last log line, uncoloured. quirk: CODEX-068 */
export function exitMessage(stderr: string): string {
  const tail = stripVTControlCharacters(stderr).trim().split(/\r?\n/).pop();
  return tail ? `Codex exited during the turn: ${tail}` : "Codex exited during the turn.";
}

/** `turn.ended` for a `turn/completed` turn object; `lastError` is the turn's last `error`. */
export function turnEnded(t: JsonObject, lastError: JsonObject | null): NormalizedEvent {
  const status = str(t.status);
  if (status === "completed") return { type: "turn.ended", status: "completed" };
  if (status === "interrupted") return { type: "turn.ended", status: "interrupted" };
  return {
    type: "turn.ended",
    status: "failed",
    error: turnFailure(t.error ?? lastError, "The Codex turn failed."),
  };
}

/** `turn.ended` for input that never reached Codex: stopped first (`err` null), or refused. */
export function turnUnsent(err: unknown): NormalizedEvent {
  if (err === null) return { type: "turn.ended", status: "interrupted", notAccepted: true };
  const account =
    err instanceof ProviderError && (err.code === "billingAmbiguous" || err.code === "signedOut");
  const message = err instanceof Error ? err.message : String(err);
  const error: TurnFailure = { kind: account ? "auth" : "protocol", message };
  return { type: "turn.ended", status: "failed", error, notAccepted: true };
}

export function planUpdated(p: JsonObject): EventOf<"plan.updated"> {
  const steps = (Array.isArray(p.plan) ? p.plan.filter(isObject) : []).map((s) => ({
    text: str(s.step) ?? "",
    status:
      s.status === "completed"
        ? ("completed" as const)
        : s.status === "inProgress"
          ? ("inProgress" as const)
          : ("pending" as const),
  }));
  const explanation = str(p.explanation);
  return { type: "plan.updated", steps, ...(explanation ? { explanation } : {}) };
}

/**
 * Usage from `thread/tokenUsage/updated`: `total` is cumulative billing (the engine subtracts the
 * previous total); `last` is only the latest request's context. quirk: CODEX-018
 */
export function usageEvent(p: JsonObject): EventOf<"usage"> {
  const u = isObject(p.tokenUsage) ? p.tokenUsage : {};
  const total = isObject(u.total) ? u.total : {};
  const n = (v: unknown) => (typeof v === "number" && v >= 0 ? Math.round(v) : 0);
  // quirk: CODEX-050 — Codex counts cache reads inside inputTokens; TokenUsage wants them apart.
  const cached = Math.min(n(total.cachedInputTokens), n(total.inputTokens));
  return {
    type: "usage",
    usage: {
      inputTokens: n(total.inputTokens) - cached,
      outputTokens: n(total.outputTokens),
      cachedInputTokens: cached,
      reasoningTokens: n(total.reasoningOutputTokens),
      costUsdHint: null,
      scope: "cumulative",
    },
  };
}
