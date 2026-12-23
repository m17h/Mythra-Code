// Synthetic Claude Code frames for the contract scenarios nobody should pay to record (crash, usage
// limit, resume, steer...). They follow the wire shapes seen live on CLI 2.1.346; the recorded
// fixtures (fixtures/claude/*.jsonl) cover a plain answer, an approval and an interrupted tool.
import type { RawFrame } from "@mythra/provider-kit";

export const FAKE_VERSION = "2.1.346";
/** The recorded session id; the fake replaces it with the live one. */
export const REC_SESSION = "00000000-0000-4000-8000-000000000000";
const PROMPT = "00000000-0000-4000-8000-0000000000a1";
const SECOND = "00000000-0000-4000-8000-0000000000a2";

type Data = Record<string, unknown>;
let clock = 0;
const out = (data: Data, gap = 5): RawFrame => {
  clock += gap;
  return { t: clock, dir: "out", data };
};
const inp = (data: Data): RawFrame => ({ t: clock, dir: "in", data });
const base = { session_id: REC_SESSION };

export function initAnswer(): RawFrame {
  return out({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "initialize",
      response: {
        commands: [],
        agents: [],
        output_style: "default",
        available_output_styles: ["default"],
        models: [
          {
            value: "default",
            resolvedModel: "claude-opus-5-5",
            displayName: "Default",
            description: "",
          },
          {
            value: "haiku",
            resolvedModel: "claude-haiku-5-5",
            displayName: "Haiku",
            description: "",
          },
        ],
        account: {
          email: "user@example.com",
          organization: "Example",
          subscriptionType: "Claude Ultra",
          apiProvider: "firstParty",
        },
        claude_code_version: FAKE_VERSION,
      },
    },
  });
}

export const user = (uuid: string, text = "hi"): RawFrame =>
  inp({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid });
export const lifecycle = (uuid: string, state: string): RawFrame =>
  out({ type: "command_lifecycle", command_uuid: uuid, state, ...base });

function begin(uuid: string, text?: string): RawFrame[] {
  return [
    user(uuid, text),
    lifecycle(uuid, "queued"),
    lifecycle(uuid, "started"),
    out({
      type: "system",
      subtype: "init",
      claude_code_version: FAKE_VERSION,
      model: "haiku",
      ...base,
    }),
  ];
}

/** A streamed assistant message with one text block, as the CLI sends it. */
export function say(msg: string, text: string, gap = 5): RawFrame[] {
  const ev = (event: Data, g = gap) =>
    out({ type: "stream_event", event, parent_tool_use_id: null, api_message_id: msg, ...base }, g);
  const words = text.split(/(?<= )/);
  return [
    ev({ type: "message_start", message: { id: msg, role: "assistant", content: [] } }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ...words.map((w) =>
      ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: w } }),
    ),
    out({
      type: "assistant",
      message: { id: msg, role: "assistant", content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      ...base,
    }),
    ev({ type: "content_block_stop", index: 0 }),
    ev({ type: "message_stop" }),
  ];
}

export function result(uuids: string[], extra: Data = {}): RawFrame {
  return out({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "done",
    num_turns: 1,
    user_message_uuids: uuids,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    model_usage_since_last_result: {
      "claude-haiku-5-5": {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUSD: 0.0001,
      },
    },
    ...base,
    ...extra,
  });
}

const answer = (uuid: string, msg: string, text: string, gap = 5): RawFrame[] => [
  ...begin(uuid),
  ...say(msg, text, gap),
  result([uuid]),
  lifecycle(uuid, "completed"),
];

export function toolUse(id: string, name: string, input: Data): RawFrame {
  return out({
    type: "assistant",
    message: {
      id: `msg_${id}`,
      role: "assistant",
      content: [{ type: "tool_use", id, name, input }],
    },
    parent_tool_use_id: null,
    ...base,
  });
}

export const toolResult = (
  id: string,
  content: string | Data[],
  isError = false,
  extra: Data = {},
): RawFrame =>
  out({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
    },
    parent_tool_use_id: null,
    ...base,
    ...extra,
  });

/** A Bash result as the CLI relays it: the text in `content`, the streams in `tool_use_result`. */
const bashResult = (id: string, stdout: string, stderr = "", code = 0): RawFrame =>
  toolResult(id, code === 0 ? stdout : `Exit code ${code}\n${stdout}${stderr}`, code !== 0, {
    tool_use_result: { stdout, stderr, interrupted: false, isImage: false },
  });

export const COMMAND_OUTPUT = {
  test: "> sample@1.0.0 test\n> vitest run\n\n \u2713 adds numbers (2 ms)\n\nTests  1 passed (1)\n",
  lint: "src/app.ts:3:7 unused variable 'x'\n",
};

export const canUseTool = (requestId: string, tool: string, input: Data): RawFrame =>
  out({
    type: "control_request",
    request_id: requestId,
    request: { subtype: "can_use_tool", tool_name: tool, input, tool_use_id: requestId },
  });
export const permissionAnswer = (requestId: string): RawFrame =>
  inp({ type: "control_response", response: { subtype: "success", request_id: requestId } });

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
    { t: clock, dir: "err", data: "fatal: something broke\n" },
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
  // quirk: CLAUDE-086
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

export const SYNTHETIC_SCENARIOS = Object.keys(SCENARIOS);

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
 * quirk: CLAUDE-086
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
  clock = 0;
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
