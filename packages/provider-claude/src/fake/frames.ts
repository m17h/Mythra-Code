// The frames a synthetic Claude Code turn is made of. They follow the wire shapes seen live on CLI
// 2.1.346.
import type { RawFrame } from "@mythra/provider-kit";

export const FAKE_VERSION = "2.1.346";
/** The recorded session id; the fake replaces it with the live one. */
export const REC_SESSION = "00000000-0000-4000-8000-000000000000";
export const PROMPT = "00000000-0000-4000-8000-0000000000a1";
export const SECOND = "00000000-0000-4000-8000-0000000000a2";

export type Data = Record<string, unknown>;
let clock = 0;
/** The next frame is a scenario's first. */
export const restartClock = () => {
  clock = 0;
};
export const out = (data: Data, gap = 5): RawFrame => {
  clock += gap;
  return { t: clock, dir: "out", data };
};
export const inp = (data: Data): RawFrame => ({ t: clock, dir: "in", data });
export const err = (data: string): RawFrame => ({ t: clock, dir: "err", data });
export const base = { session_id: REC_SESSION };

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

export function begin(uuid: string, text?: string): RawFrame[] {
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

export const answer = (uuid: string, msg: string, text: string, gap = 5): RawFrame[] => [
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
export const bashResult = (id: string, stdout: string, stderr = "", code = 0): RawFrame =>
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
