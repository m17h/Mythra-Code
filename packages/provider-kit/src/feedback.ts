// Feedback on passages of the agent's earlier replies (decisions/0017, 18), as every provider reads it:
// each passage as a markdown quote with words that say what it is, ahead of the user's own text.
import type { TurnSend } from "./adapter.ts";

const quote = (text: string): string =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");

/** The text a provider is sent: the quoted passages, then what the user wrote about them. */
export function messageText({
  text,
  feedback,
}: {
  text: string;
  feedback?: TurnSend["feedback"] | undefined;
}): string {
  if (!feedback?.length) return text;
  const parts =
    feedback.length === 1
      ? ["Feedback on this part of your earlier reply:", ...feedback.map((p) => quote(p.text))]
      : [
          `Feedback on these ${feedback.length} parts of your earlier replies:`,
          ...feedback.map((p, i) => `Part ${i + 1}:\n\n${quote(p.text)}`),
        ];
  return [...parts, text].filter(Boolean).join("\n\n");
}
