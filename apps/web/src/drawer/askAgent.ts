// The messages the Run button writes for the user when they ask the agent to help with it. They're
// ordinary messages: the thread shows them, and an agent at work gets them next.
import type { ThreadId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { errorText, type RunSession } from "./data.ts";
import type { LogLine } from "./log.ts";
import { runName } from "./runState.ts";

export const SETUP_MESSAGE = `Set up this project's Run button, so I can start the app without a terminal.

Work out how the project runs, then save its commands with Mythra's Run commands tool: first the one that starts the app, then any others I'd use, like the tests or a build. Give each a short, plain name. If something has to run first, such as an install, set it as what runs before.`;

const TAIL_LINES = 40;
const TAIL_CHARS = 4_000;

/** The end of a run's output, as an agent should read it. */
function tailOf(lines: readonly LogLine[]): string {
  const text = lines
    .slice(-TAIL_LINES)
    .map((l) => l.text)
    .join("\n")
    .trim();
  return text.length > TAIL_CHARS ? `…${text.slice(-TAIL_CHARS)}` : text;
}

/** "Fix this" for a run that failed: what ran, where, how it ended and the end of its output. */
export function fixMessage(run: RunSession, lines: readonly LogLine[]): string {
  const setup = run.status === "failed" && run.failedPhase === "setup";
  const command = (setup && run.beforeEachRun) || run.command;
  const code = run.exitCode === undefined ? "" : ` with code ${run.exitCode}`;
  const how = run.status === "failed" && !setup ? "didn't start" : `failed${code}`;
  const tail = tailOf(lines);
  // Longer than any run of backticks in the output, so the output can't end its own block.
  const longest = Math.max(2, ...[...tail.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return [
    `Run failed: ${runName(run)}. Find out why and fix it. If the saved Run command is wrong, correct it.`,
    `Command: ${command}\nFolder: ${run.cwd}\nResult: ${setup ? "the command before the run " : ""}${how}`,
    ...(tail ? [`The end of its output:\n\n${fence}\n${tail}\n${fence}`] : []),
  ].join("\n\n");
}

const TELLING =
  /\b[A-Za-z]*(Error|Exception)\b|\berror\b ?[:[]|EADDRINUSE|cannot find|can't find|not recognized|not found|no such file|missing script|panicked at/i;
/** Lines a package manager adds after the real one. */
const NOISE = /ELIFECYCLE|^npm (err!|error) (code|A complete log)/i;

/** The line that says what went wrong, when the end of the output has one. */
export function tellingLine(lines: readonly LogLine[]): string | null {
  const line = lines
    .slice(-60)
    .map((l) => l.text.trim())
    .find((t) => TELLING.test(t) && !NOISE.test(t));
  return line ? line.slice(0, 300) : null;
}

/** Sends one of these messages in the thread, once per press. */
export function useAskAgent(threadId: string) {
  const client = useClient();
  const allowed = useCanCall("turn.send");
  const busy = useRef(false);
  const [error, setError] = useState<string>();
  const ask = async (text: string): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setError(undefined);
    try {
      await client.call("turn.send", { threadId: threadId as ThreadId, input: { text } });
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      busy.current = false;
    }
  };
  return { ask, allowed, error };
}
