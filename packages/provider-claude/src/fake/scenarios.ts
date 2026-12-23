// Synthetic Claude Code turns for the contract scenarios nobody should pay to record (crash, usage
// limit, resume, steer...), built from frames.ts. The recorded fixtures (fixtures/claude/*.jsonl)
// cover a plain answer, an approval and an interrupted tool.
import type { RawFrame } from "@mythra/provider-kit";
import {
  answer,
  base,
  bashResult,
  begin,
  COMMAND_OUTPUT,
  canUseTool,
  type Data,
  err,
  initAnswer,
  inp,
  lifecycle,
  out,
  PROMPT,
  permissionAnswer,
  restartClock,
  result,
  SECOND,
  say,
  toolResult,
  toolUse,
  user,
} from "./frames.ts";

const SCENARIOS: Record<string, () => RawFrame[]> = {
  stream: () => answer(PROMPT, "msg_stream", "Hello there."),
  slow: () => answer(PROMPT, "msg_slow", "one two three four five six", 80),
  longTool: () => [
    ...begin(PROMPT),
    toolUse("toolu_long", "Bash", { command: "sleep 60" }),
    inp({ type: "control_request", request: { subtype: "interrupt" } }),
    toolResult("toolu_long", "Interrupted", true),
    result([PROMPT], {
      subtype: "error_during_execution",
      is_error: true,
      terminal_reason: "aborted_tools",
    }),
    lifecycle(PROMPT, "cancelled"),
  ],
  approval: () => [
    ...begin(PROMPT),
    toolUse("toolu_write", "Write", { file_path: "a.txt", content: "x" }),
    canUseTool("toolu_write", "Write", { file_path: "a.txt", content: "x" }),
    permissionAnswer("toolu_write"),
    toolResult("toolu_write", "File created"),
    ...say("msg_after", "Done."),
    result([PROMPT]),
    lifecycle(PROMPT, "completed"),
  ],
  commandOutput: () => [
    ...begin(PROMPT),
    toolUse("toolu_test", "Bash", { command: "npm test", description: "Run the tests" }),
    bashResult("toolu_test", COMMAND_OUTPUT.test),
    toolUse("toolu_lint", "Bash", { command: "npm run lint" }),
    bashResult("toolu_lint", "", COMMAND_OUTPUT.lint, 1),
    toolUse("toolu_read", "Read", { file_path: "a.txt" }),
    toolResult("toolu_read", [{ type: "text", text: "file text, not command output" }]),
    ...say("msg_cmd", "Tests pass; lint has one warning."),
    result([PROMPT]),
    lifecycle(PROMPT, "completed"),
  ],
  question: () => {
    const input = {
      questions: [
        {
          question: "Which color?",
          header: "Color",
          multiSelect: false,
          options: [
            { label: "Red", description: "warm" },
            { label: "Blue", description: "cool" },
          ],
        },
      ],
    };
    return [
      ...begin(PROMPT),
      toolUse("toolu_ask", "AskUserQuestion", input),
      canUseTool("toolu_ask", "AskUserQuestion", input),
      permissionAnswer("toolu_ask"),
      toolResult("toolu_ask", "User answered"),
      ...say("msg_q", "Red it is."),
      result([PROMPT]),
      lifecycle(PROMPT, "completed"),
    ];
  },
  crash: () => [
    ...begin(PROMPT),
    err("fatal: something broke\n"),
    out({ type: "mythra_fake", op: "exit", code: 3 }),
  ],
  usageLimit: () => [
    ...begin(PROMPT),
    out({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000, rateLimitType: "five_hour" },
      ...base,
    }),
    out({
      type: "assistant",
      error: "rate_limit",
      message: {
        id: "msg_limit",
        role: "assistant",
        content: [{ type: "text", text: "You've hit your limit" }],
      },
      parent_tool_use_id: null,
      ...base,
    }),
    result([PROMPT], { is_error: true, result: "You've hit your limit", api_error_status: 429 }),
    lifecycle(PROMPT, "completed"),
  ],
  // A model the API refuses. The fake CLI answers by its environment (refusalFrames).
  // quirk: CLAUDE-087
  modelRefused: () => [
    ...begin(PROMPT),
    out({ type: "mythra_fake", op: "modelRefused", id: PROMPT }),
    lifecycle(PROMPT, "completed"),
  ],
  resume: () => [
    ...answer(PROMPT, "msg_r1", "Noted: 7."),
    out({ type: "mythra_fake", op: "restart" }),
    ...answer(SECOND, "msg_r2", "It was 7."),
  ],
  // quirk: CLAUDE-064
  images: () => [
    ...begin(PROMPT),
    out({ type: "mythra_fake", op: "describePrompt", msg: "msg_img" }),
    result([PROMPT]),
    lifecycle(PROMPT, "completed"),
  ],
  // quirk: CLAUDE-075
  mentions: () => [
    ...begin(PROMPT),
    out({ type: "mythra_fake", op: "describePrompt", msg: "msg_mention" }),
    result([PROMPT]),
    lifecycle(PROMPT, "completed"),
  ],
  // The agent prints the key's variable; the fake CLI answers from its own environment.
  // quirk: CLAUDE-077
  echoKey: () => [
    ...begin(PROMPT),
    toolUse("toolu_env", "Bash", { command: ECHO_KEY }),
    out({ type: "mythra_fake", op: "echoKey", id: "toolu_env" }),
    ...say("msg_env", "Printed it."),
    result([PROMPT]),
    lifecycle(PROMPT, "completed"),
  ],
  // Every call the mode in effect asks about, as recorded (mode-asks.ts), then the mode's name.
  // quirk: CLAUDE-077
  modeAsks: () => [
    ...begin(PROMPT),
    out({ type: "mythra_fake", op: "modeAsks" }),
    result([PROMPT]),
    lifecycle(PROMPT, "completed"),
  ],
  steer: () => [
    ...begin(PROMPT),
    ...say("msg_wait", "Waiting for your note."),
    user(SECOND, "note"),
    lifecycle(SECOND, "queued"),
    lifecycle(SECOND, "started"),
    ...say("msg_note", "Got the note."),
    result([PROMPT, SECOND]),
    lifecycle(SECOND, "completed"),
    lifecycle(PROMPT, "completed"),
  ],
};

const ECHO_KEY = "echo KEY=[$ANTHROPIC_API_KEY]";

/**
 * What Claude Code does with `echo KEY=[$ANTHROPIC_API_KEY]` (api-key-billing.json): the command
 * prints the key, unless the process runs scrubbed. A variable it can't check asks first in every
 * mode but Full access (permissions-on-key.json).
 * quirk: CLAUDE-077
 */
export function echoKeyFrames(
  id: string,
  env: Record<string, string | undefined>,
  mode: string,
): RawFrame[] {
  const scrubbed = env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === "1";
  const asks = [canUseTool(id, "Bash", { command: ECHO_KEY }), permissionAnswer(id)];
  const key = scrubbed ? "" : (env.ANTHROPIC_API_KEY ?? "");
  return [...(mode === "bypassPermissions" ? [] : asks), bashResult(id, `KEY=[${key}]\n`)];
}

/**
 * What Claude Code does when the API refuses the model by name: it answers with another one, unless
 * told not to; then the turn fails. Not recorded (a refusal needs a paid request): the wording and the
 * switch are from Claude Code's docs, the frames follow its other API errors.
 * quirk: CLAUDE-087
 */
export function refusalFrames(
  id: string,
  env: Record<string, string | undefined>,
  model: string,
): RawFrame[] {
  if (env.CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK !== "1")
    return [...say("msg_other", "Another model answered."), result([id])];
  const text = `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.`;
  return [
    out({
      type: "assistant",
      error: "model_not_found",
      message: { id: "msg_refused", role: "assistant", content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      ...base,
    }),
    result([id], { is_error: true, result: text, api_error_status: 404 }),
  ];
}

export function syntheticFrames(name: string): RawFrame[] {
  const make = SCENARIOS[name];
  if (!make) throw new Error(`no synthetic Claude scenario "${name}"`);
  restartClock();
  return [initAnswer(), ...make()];
}

/**
 * A user message's content as one line: `text:<text>` or `image:<media type>:<base64 length>` per
 * block, joined by ` | `. The fake CLI answers the `images` scenario with it.
 */
export function describeContent(content: unknown): string {
  if (typeof content === "string") return `text:${content}`;
  if (!Array.isArray(content)) return "none";
  return content
    .map((b: Data) => {
      if (b?.type === "text") return `text:${String(b.text)}`;
      const src = (b?.source ?? {}) as Data;
      if (b?.type === "image" && src.type === "base64") {
        return `image:${String(src.media_type)}:${String(src.data).length}`;
      }
      return `other:${String(b?.type)}`;
    })
    .join(" | ");
}
