// What a Claude user message carries: its text, and the images attached to it.
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { ProviderError, type TurnSend } from "@mythra/provider-kit";
import { classifySlash } from "./options.ts";

export const unconfirmed = (): ProviderError =>
  new ProviderError("deliveryUnknown", "Claude didn't confirm or refuse the steer.");

/** A slash command is text only; images go with ordinary messages. Refused before writing. */
export function refuseImages(input: TurnSend): void {
  if (input.images?.length && classifySlash(input.text) === "command") {
    throw new ProviderError("unsupported", "a slash command can't carry images; nothing was sent");
  }
}

/**
 * The message as Claude reads it: plain text, or base64 image blocks followed by the text.
 * quirk: CLAUDE-064
 */
export function userContent(input: TurnSend): SDKUserMessage["message"]["content"] {
  const images = input.images ?? [];
  if (images.length === 0) return input.text;
  return [
    ...images.map((i) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: i.mime, data: i.dataBase64 },
    })),
    ...(input.text ? [{ type: "text" as const, text: input.text }] : []),
  ];
}
