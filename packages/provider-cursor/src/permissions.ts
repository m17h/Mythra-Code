// Cursor's permission requests and questions, translated both ways, and the permission modes.
// A request the mode decides by itself is answered without asking anyone.
import type { PermissionMode } from "@mythra/protocol";
import { type EventOf, grantKey, type ProviderAnswer, ProviderError } from "@mythra/provider-kit";
import { arr, isObject, type JsonObject, type RpcId, str } from "./wire.ts";

/**
 * Cursor edits inside the workspace without asking, so it has no "Ask first" level, and nothing
 * but Cursor's own checks holds a level: no OS sandbox (Mythra pins Cursor's off). Read-only is
 * Cursor's Ask mode with every request denied; Auto-edit is its Agent mode with requests going to
 * the user; Full access is its Agent mode with Mythra allowing every request.
 * quirk: CURSOR-007, CURSOR-017
 */
export const CURSOR_PERMISSION_MODES: PermissionMode[] = [
  { id: "readOnly", label: "Read-only", level: "readOnly", enforcement: "approvalOnly" },
  { id: "autoEdit", label: "Auto-edit", level: "autoEdit", enforcement: "approvalOnly" },
  { id: "full", label: "Full access", level: "full", enforcement: "none" },
];

export type CursorModeId = "readOnly" | "autoEdit" | "full";

export function cursorModeId(id: string): CursorModeId {
  if (id === "readOnly" || id === "autoEdit" || id === "full") return id;
  throw new ProviderError("unsupported", `Cursor has no permission mode "${id}"`);
}

/** The ACP session mode for a level: set on every session, since a loaded one keeps its own. */
export function acpMode(id: CursorModeId): "ask" | "agent" {
  return id === "readOnly" ? "ask" : "agent";
}

// ── Permission requests ────────────────────────────────────────────────────────────────────────

interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface PermissionRequest {
  kind: "approval";
  rpcId: RpcId;
  toolCallId: string;
  title: string;
  toolKind: string;
  text: string;
  paths: string[];
  options: PermissionOption[];
}

export function parsePermission(rpcId: RpcId, params: JsonObject): PermissionRequest {
  const call = isObject(params.toolCall) ? params.toolCall : {};
  const text: string[] = [];
  const paths: string[] = [];
  for (const c of arr(call.content)) {
    if (!isObject(c)) continue;
    if (c.type === "diff" && typeof c.path === "string") paths.push(c.path);
    const inner = isObject(c.content) ? c.content : null;
    if (inner?.type === "text" && typeof inner.text === "string") text.push(inner.text);
  }
  return {
    kind: "approval",
    rpcId,
    toolCallId: str(call.toolCallId) ?? "",
    title: str(call.title) ?? "Cursor asks for permission",
    toolKind: str(call.kind) ?? "other",
    text: text.join("\n"),
    paths,
    options: arr(params.options).flatMap((o) =>
      isObject(o) && typeof o.optionId === "string"
        ? [{ optionId: o.optionId, name: str(o.name) ?? o.optionId, kind: str(o.kind) ?? "" }]
        : [],
    ),
  };
}

/** A shell title is the command in backticks, with inner backticks escaped. */
export function commandOfTitle(title: string): string | undefined {
  const m = /^`([\s\S]*)`$/.exec(title);
  return m?.[1]?.replaceAll("\\`", "`");
}

/** A title as plain text: Cursor writes commands and paths in it as Markdown code spans. */
export function plainTitle(title: string): string {
  return title.replace(/`((?:\\`|[^`])+)`/g, (_, inner: string) => inner.replaceAll("\\`", "`"));
}

/** What a request asks, as plain text; a shell command reads "Run <command>?", like Codex's. */
function approvalTitle(title: string, command: string | undefined): string {
  if (command === undefined) return plainTitle(title);
  const [first = "", ...more] = command.trim().split(/\r?\n/);
  return `Run ${first}${more.length ? " …" : ""}?`;
}

function within(path: string, root: string): boolean {
  const norm = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const a = norm(path);
  const b = norm(root);
  return a === b || a.startsWith(`${b}/`);
}

type Action = Extract<EventOf<"request.opened">["prompt"], { kind: "approval" }>["action"];

function actionOf(req: PermissionRequest, cwd: string | null, mcp: boolean): Action {
  if (req.toolCallId.startsWith("web_")) return "network";
  if (mcp) return "mcpTool";
  switch (req.toolKind) {
    case "execute":
      return "command";
    case "edit":
    case "delete":
    case "move": {
      const outside =
        cwd !== null && req.paths.some((p) => /^([a-z]:)?[\\/]/i.test(p) && !within(p, cwd));
      return outside ? "outsideCheckout" : "fileChange";
    }
    case "fetch":
      return "network";
    default:
      return "other";
  }
}

/**
 * "Allow always" adds an allowlist entry to Cursor's settings, which for Mythra is the copy that
 * the next process start replaces: it lasts for this session only, and says so.
 * quirk: CURSOR-008
 */
function optionKind(kind: string): EventOf<"request.opened">["options"][number]["kind"] {
  switch (kind) {
    case "allow_once":
      return "allow";
    case "allow_always":
      return "allowSession";
    case "reject_once":
    case "reject_always":
      return "deny";
    default:
      return "other";
  }
}

function optionLabel(o: PermissionOption): string {
  switch (o.kind) {
    case "allow_once":
      return "Allow once";
    case "allow_always":
      return "Allow for this session";
    case "reject_once":
      return "Deny";
    default:
      return o.name;
  }
}

export function approvalEvent(
  requestId: string,
  req: PermissionRequest,
  o: { cwd: string | null; mcp: boolean },
): EventOf<"request.opened"> {
  const command = req.toolKind === "execute" ? commandOfTitle(req.title) : undefined;
  return {
    type: "request.opened",
    requestId,
    prompt: {
      kind: "approval",
      action: actionOf(req, o.cwd, o.mcp),
      title: approvalTitle(req.title, command),
      ...(req.text ? { detail: req.text } : {}),
      ...(command ? { command } : {}),
      ...(command && o.cwd ? { cwd: o.cwd } : {}),
      ...(req.paths.length ? { paths: req.paths } : {}),
    },
    options: req.options.map((opt) => ({
      id: opt.optionId,
      label: optionLabel(opt),
      kind: optionKind(opt.kind),
    })),
  };
}

/**
 * What "Allow for this session" is remembered as: this very request. Cursor's own rule is at least as
 * wide (the command, the path, the MCP tool). Undefined when the request doesn't say what it's about.
 * quirk: CURSOR-032
 */
export function requestGrant(
  req: PermissionRequest,
  o: { cwd: string | null; mcp: boolean },
): string | undefined {
  const command = req.toolKind === "execute" ? commandOfTitle(req.title) : undefined;
  if (!command && !req.paths.length && !o.mcp) return undefined;
  return grantKey(o.cwd, req.toolKind, req.title, req.text, req.paths);
}

/** The option that allows for the session, if Cursor offers one. */
export function sessionOption(req: PermissionRequest): string | undefined {
  return req.options.find((o) => o.kind === "allow_always")?.optionId;
}

/** The ACP answer for a user's choice; an option Cursor didn't offer is refused. */
export function permissionResult(req: PermissionRequest, answer: ProviderAnswer): JsonObject {
  if (answer.kind !== "approval") {
    throw new ProviderError("protocol", `an approval needs an approval answer, not ${answer.kind}`);
  }
  if (!req.options.some((o) => o.optionId === answer.optionId)) {
    throw new ProviderError("protocol", `Cursor didn't offer the option "${answer.optionId}"`);
  }
  return { outcome: { outcome: "selected", optionId: answer.optionId } };
}

/**
 * The answer a mode gives by itself, or null to ask the user. Mythra's own tools are allowed in
 * every mode, like Claude's. Read-only denies everything else and Full access allows everything,
 * each with a one-off option only, so nothing is saved; without one, Read-only cancels (Cursor
 * reads that as a refusal) and Full access asks.
 * quirk: CURSOR-007, CURSOR-008, CURSOR-021
 */
export function autoResult(
  mode: CursorModeId,
  req: PermissionRequest,
  mythra: boolean,
): JsonObject | null {
  const pick = (kind: string) => req.options.find((o) => o.kind === kind)?.optionId;
  const select = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });
  if (mythra || mode === "full") {
    const allow = pick("allow_once");
    return allow ? select(allow) : null;
  }
  if (mode === "readOnly") {
    const deny = pick("reject_once");
    return deny ? select(deny) : { outcome: { outcome: "cancelled" } };
  }
  return null;
}

// ── Questions (`cursor/ask_question`) ──────────────────────────────────────────────────────────

export interface QuestionRequest {
  kind: "question";
  rpcId: RpcId;
  toolCallId: string;
  questions: {
    id: string;
    prompt: string;
    options: { id: string; label: string }[];
    multi: boolean;
  }[];
}

/**
 * Cursor asks through its own extension method, falling back to permission requests without it.
 * quirk: CURSOR-012
 */
export function parseQuestion(rpcId: RpcId, params: JsonObject): QuestionRequest {
  return {
    kind: "question",
    rpcId,
    toolCallId: str(params.toolCallId) ?? "",
    questions: arr(params.questions).flatMap((q) => {
      if (!isObject(q) || typeof q.id !== "string") return [];
      const options = arr(q.options).flatMap((o) =>
        isObject(o) && typeof o.id === "string" ? [{ id: o.id, label: str(o.label) ?? o.id }] : [],
      );
      return [{ id: q.id, prompt: str(q.prompt) ?? "", options, multi: q.allowMultiple === true }];
    }),
  };
}

export function questionEvent(requestId: string, q: QuestionRequest): EventOf<"request.opened"> {
  return {
    type: "request.opened",
    requestId,
    prompt: {
      kind: "question",
      questions: q.questions.map((x) => ({
        id: x.id,
        text: x.prompt,
        options: x.options.map((o) => ({ id: o.id, label: o.label })),
        multiSelect: x.multi,
        // Cursor's questions take only their options.
        allowText: false,
      })),
    },
    options: [],
  };
}

/** The extension's answer. With no option chosen, any typed text goes back as the skip reason. */
export function questionResult(q: QuestionRequest, answer: ProviderAnswer): JsonObject {
  if (answer.kind !== "question") {
    throw new ProviderError("protocol", `a question needs a question answer, not ${answer.kind}`);
  }
  const known = new Map(q.questions.map((x) => [x.id, new Set(x.options.map((o) => o.id))]));
  const answers = answer.answers.flatMap((a) => {
    const ids = a.optionIds.filter((id) => known.get(a.questionId)?.has(id));
    return ids.length ? [{ questionId: a.questionId, selectedOptionIds: ids }] : [];
  });
  if (answers.length) return { outcome: { outcome: "answered", answers } };
  const text = answer.answers
    .map((a) => a.text?.trim() ?? "")
    .filter(Boolean)
    .join("\n");
  return {
    outcome: {
      outcome: "skipped",
      reason: text
        ? `The user answered in their own words: ${text}`
        : "The user skipped the questions.",
    },
  };
}
