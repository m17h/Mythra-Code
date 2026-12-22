// What a Claude user message carries: its text, and the images attached to it.
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { messageText, ProviderError, type TurnSend } from "@mythra/provider-kit";
import { classifySlash } from "./options.ts";

export const unconfirmed = (): ProviderError =>
  new ProviderError("deliveryUnknown", "Claude didn't confirm or refuse the steer.");

/** A slash command is text only; the rest goes with ordinary messages. Refused before writing. */
export function refuseWithCommand(input: TurnSend): void {
  const what = input.images?.length ? "images" : input.feedback?.length ? "feedback" : null;
  if (what && classifySlash(input.text) === "command") {
    throw new ProviderError("unsupported", `a slash command can't carry ${what}; nothing was sent`);
  }
}

/**
 * Whether to mark the message composed: no slash command, and no `@` file mention read in. One that
 * starts with a path is. So is one with quoted passages where the user mentions nothing: what an
 * agent wrote after an `@` must not make Claude Code read a file.
 * quirk: CLAUDE-013, CLAUDE-075
 */
export function isComposed(input: TurnSend): boolean {
  if (input.feedback?.length) return !/(^|\s)@\S/.test(input.text);
  return classifySlash(input.text) === "path";
}

/**
 * The message as Claude reads it: plain text, or base64 image blocks followed by the text.
 * quirk: CLAUDE-064
 */
export function userContent(input: TurnSend): SDKUserMessage["message"]["content"] {
  const images = input.images ?? [];
  const text = messageText(input);
  if (images.length === 0) return text;
  return [
    ...images.map((i) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: i.mime, data: i.dataBase64 },
    })),
    ...(text ? [{ type: "text" as const, text }] : []),
  ];
}
