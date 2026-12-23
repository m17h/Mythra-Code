// What a needs-you row says after the agent's name: "wants to run a command", "has a question".
// From the request the engine sent when the thread is open, else from the entry's kind alone.
import type { EntityOf } from "@mythra/client";
import { RequestPrompt } from "@mythra/protocol";
import { runPhrase } from "../data/requests.ts";
import type { DeskEntry } from "./model.ts";

type Request = EntityOf<"request">;

function requestPhrase(prompt: RequestPrompt): string {
  switch (prompt.kind) {
    case "approval": {
      const n = prompt.paths?.length ?? 0;
      switch (prompt.action) {
        case "command":
          return "wants to run a command";
        case "fileChange":
          return n > 1 ? `wants to edit ${n} files` : "wants to edit a file";
        case "network":
          return "wants network access";
        case "mcpTool":
          return "wants to use a tool";
        case "outsideCheckout":
          return "wants to write outside its checkout";
        default:
          return "wants your approval";
      }
    }
    case "question":
      return prompt.questions.length > 1 ? "has some questions" : "has a question";
    case "childLaunch":
      return "wants to start an agent";
    case "runControl":
      return runPhrase(prompt);
  }
}

const BY_KIND: Partial<Record<DeskEntry["kind"], string>> = {
  approval: "wants your approval",
  question: "has a question",
  childLaunch: "wants to start an agent",
  runControl: "wants to use Run",
};

/** The phrase for a request entry, or undefined when the entry isn't a request. */
export function entryPhrase(entry: DeskEntry, request: Request | undefined): string | undefined {
  if (!entry.refs.requestId) return undefined;
  const parsed = request ? RequestPrompt.safeParse(request.prompt) : undefined;
  if (parsed?.success) return requestPhrase(parsed.data);
  return BY_KIND[entry.kind] ?? "needs you";
}
