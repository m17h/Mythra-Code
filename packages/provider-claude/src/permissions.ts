// Claude's permission callback, translated both ways: a `can_use_tool` request becomes an approval
// or a question, and the user's answer becomes the SDK's PermissionResult. Permission modes that
// decide by themselves (full access, read-only) answer here without asking anyone.
import { isAbsolute, relative, resolve } from "node:path";
import type {
  CanUseTool,
  PermissionResult,
  Query,
  PermissionMode as SdkPermissionMode,
} from "@anthropic-ai/claude-agent-sdk";
import type { PermissionMode, ToolKind } from "@mythra/protocol";
import type { EventOf, ProviderAnswer } from "@mythra/provider-kit";

/** The wire shape of a permission request (`control_request` / `can_use_tool`). */
export interface CanUseToolRequest {
  subtype: "can_use_tool";
  tool_name: string;
  input: Record<string, unknown>;
  tool_use_id?: string;
  permission_suggestions?: unknown[];
  description?: string;
  title?: string;
  blocked_path?: string;
}

/**
 * Mythra runs Claude Code without an OS sandbox (and it has none on native Windows), so only its
 * permission check holds a mode to its level: a command the user allows runs with the user's full
 * access. Full access has no check either.
 */
export const CLAUDE_PERMISSION_MODES: PermissionMode[] = [
  { id: "readOnly", label: "Read-only", level: "readOnly", enforcement: "approvalOnly" },
  { id: "default", label: "Ask", level: "ask", enforcement: "approvalOnly" },
  { id: "acceptEdits", label: "Auto-edit", level: "autoEdit", enforcement: "approvalOnly" },
  { id: "bypassPermissions", label: "Full access", level: "full", enforcement: "none" },
];

/**
 * The SDK mode for a Mythra mode id. Read-only runs in the normal mode and denies by callback,
 * because `dontAsk` also silences the model's questions.
 * quirk: CLAUDE-034
 */
export function sdkPermissionMode(id: string): SdkPermissionMode {
  switch (id) {
    case "readOnly":
    case "default":
      return "default";
    case "acceptEdits":
      return "acceptEdits";
    case "bypassPermissions":
      return "bypassPermissions";
    default:
      throw new Error(`unknown Claude permission mode "${id}"`);
  }
}

/**
 * The key's scrub starts Claude Code in its default mode whatever was asked (CLAUDE-077). Asked
 * again once it runs, it takes the mode and keeps the scrub, so the mode means what it means on a
 * sign-in: Full access asks nothing, Edit files asks what Claude Code's own Edit files asks. True
 * when Claude Code names the mode asked for as the one in effect; anything else (another mode, no
 * mode named, a refusal) leaves the session in the default mode, emulated by `autoDecision`.
 * quirk: CLAUDE-077
 */
export async function takeMode(
  q: Pick<Query, "setPermissionMode">,
  modeId: string,
): Promise<boolean> {
  const wanted = sdkPermissionMode(modeId);
  if (wanted === "default") return true;
  const answer = await q.setPermissionMode(wanted).catch(() => undefined);
  return answer?.mode === wanted;
}

const QUESTION_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

/**
 * Answers a request without asking when the mode decides it. Mythra's own tools are allowed in
 * every mode: they take no privileged action, the engine asks the user itself where one is needed,
 * and a child's approvals go to its parent (subagents.md §2.2). They're allowed here rather than by
 * an `allowedTools` entry, which would make the SDK skip this callback for them. Full access still
 * gets some calls routed to the prompt by the CLI's own safety checks; allow them unchanged, except
 * the two that are questions for the user (CLAUDE-033). Read-only denies everything else but
 * questions (CLAUDE-034).
 * quirk: CLAUDE-033, CLAUDE-034
 */
export function autoDecision(
  modeId: string,
  toolName: string,
  scrubbed?: { input: Record<string, unknown>; cwd: string },
): PermissionResult | null {
  if (toolKind(toolName) === "mythra") return { behavior: "allow" };
  if (modeId === "bypassPermissions" && !QUESTION_TOOLS.has(toolName)) {
    return { behavior: "allow" };
  }
  if (modeId === "readOnly" && toolName !== "AskUserQuestion") {
    return { behavior: "deny", message: "This task is read-only." };
  }
  if (scrubbed && modeId === "acceptEdits" && editInside(toolName, scrubbed.input, scrubbed.cwd)) {
    return { behavior: "allow" };
  }
  return null;
}

/**
 * Edit files, when Claude Code wouldn't leave the default mode the key's scrub started it in
 * (`takeMode`, CLAUDE-077): an edit of a file inside the working folder goes ahead, as
 * `acceptEdits` lets it. Anything else still asks: a path outside the folder, and any dot-folder or
 * dotfile on the way, which covers what Claude Code protects in that mode (`.git`, `.claude`,
 * `.vscode`, shell profiles) and asks a little more than it does. Full access needs nothing here:
 * it allows every request above.
 * quirk: CLAUDE-077
 */
function editInside(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
  if (toolKind(toolName) !== "edit") return false;
  const target = str(input.file_path) ?? str(input.notebook_path);
  if (!target) return false;
  const rel = relative(resolve(cwd), resolve(cwd, target));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.split(/[\\/]/).some((part) => part.startsWith("."));
}

export function toolKind(name: string): ToolKind {
  if (name.startsWith("mcp__mythra__")) return "mythra";
  if (name.startsWith("mcp__")) return "mcp";
  switch (name) {
    case "Bash":
    case "PowerShell":
    case "BashOutput":
    case "KillShell":
      return "command";
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return "edit";
    case "Read":
      return "read";
    case "Glob":
    case "Grep":
    case "ToolSearch":
      return "search";
    case "WebFetch":
    case "WebSearch":
      return "web";
    case "Agent":
    case "Task":
      return "subagent";
    default:
      return "other";
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

interface AskQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: { label: string; description?: string }[];
}

function askQuestions(input: Record<string, unknown>): AskQuestion[] {
  const qs = Array.isArray(input.questions) ? input.questions : [];
  return qs.filter(
    (q): q is AskQuestion => !!q && typeof q === "object" && typeof q.question === "string",
  );
}

type Opened = Omit<EventOf<"request.opened">, "type" | "requestId">;

/** What the user sees for a request. */
export function promptFor(req: CanUseToolRequest): Opened {
  const input = req.input ?? {};
  if (req.tool_name === "AskUserQuestion") {
    return {
      prompt: {
        kind: "question",
        questions: askQuestions(input).map((q, i) => ({
          id: `q${i}`,
          ...(q.header ? { header: q.header } : {}),
          text: q.question,
          options: (q.options ?? []).map((o, j) => ({
            id: `o${j}`,
            label: o.label,
            ...(o.description ? { description: o.description } : {}),
          })),
          multiSelect: q.multiSelect === true,
          allowText: true,
        })),
      },
      options: [],
    };
  }
  const kind = toolKind(req.tool_name);
  const title = req.title ?? req.description ?? `Claude wants to use ${req.tool_name}`;
  const command = str(input.command);
  const path = str(input.file_path) ?? str(input.notebook_path) ?? req.blocked_path;
  const action =
    req.tool_name === "ExitPlanMode"
      ? "other"
      : req.blocked_path
        ? "outsideCheckout"
        : kind === "command"
          ? "command"
          : kind === "edit"
            ? "fileChange"
            : kind === "web"
              ? "network"
              : kind === "mcp" || kind === "mythra"
                ? "mcpTool"
                : "other";
  const detail = req.tool_name === "ExitPlanMode" ? str(input.plan) : req.description;
  return {
    prompt: {
      kind: "approval",
      action,
      title,
      // A command's card shows the command and this, never the title.
      ...(detail && (command || detail !== title) ? { detail } : {}),
      ...(command ? { command } : {}),
      ...(path ? { paths: [path] } : {}),
    },
    options: [
      { id: "allow", label: "Allow", kind: "allow" },
      ...(req.permission_suggestions?.length
        ? [{ id: "allowSession", label: "Allow for this session", kind: "allowSession" as const }]
        : []),
      { id: "deny", label: "Deny", kind: "deny" },
    ],
  };
}

const SKIPPED =
  "The user skipped the question. Go on with your best judgement and say what you assumed.";

/** The SDK result for the user's answer. Anything unrecognised denies (fail closed). */
export function permissionResult(req: CanUseToolRequest, answer: ProviderAnswer): PermissionResult {
  const input = req.input ?? {};
  if (answer.kind === "question" && req.tool_name === "AskUserQuestion") {
    const qs = askQuestions(input);
    // Skipped: said plainly, or Claude reads an empty answer as whatever it likes.
    if (answer.answers.length === 0) return { behavior: "deny", message: SKIPPED };
    const answers: Record<string, string> = {};
    for (const a of answer.answers) {
      const q = qs[Number(a.questionId.replace(/^q/, ""))];
      if (!q) continue;
      const labels = a.optionIds
        .map((id) => q.options?.[Number(id.replace(/^o/, ""))]?.label)
        .filter((l): l is string => !!l);
      const text = a.text?.trim();
      answers[q.question] = [...labels, ...(text ? [text] : [])].join(", ");
    }
    return { behavior: "allow", updatedInput: { ...input, answers } };
  }
  if (answer.kind !== "approval") {
    return { behavior: "deny", message: "Mythra couldn't map this answer; denied." };
  }
  switch (answer.optionId) {
    case "allow":
      return { behavior: "allow" };
    case "allowSession":
      return {
        behavior: "allow",
        updatedPermissions: (req.permission_suggestions ?? []).map((s) => ({
          ...(s as object),
          destination: "session",
        })) as NonNullable<Extract<PermissionResult, { behavior: "allow" }>["updatedPermissions"]>,
      };
    default:
      return {
        behavior: "deny",
        message: answer.feedback?.trim() || "The user denied this.",
      };
  }
}

/** The wire shape of a permission request, rebuilt from the SDK callback's arguments. */
export function canUseToolRequest(
  toolName: string,
  input: Record<string, unknown>,
  o: Parameters<CanUseTool>[2],
): CanUseToolRequest {
  return {
    subtype: "can_use_tool",
    tool_name: toolName,
    input,
    tool_use_id: o.toolUseID,
    ...(o.suggestions?.length ? { permission_suggestions: o.suggestions } : {}),
    ...(o.description ? { description: o.description } : {}),
    ...(o.title ? { title: o.title } : {}),
    ...(o.blockedPath ? { blocked_path: o.blockedPath } : {}),
  };
}
