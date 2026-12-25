import { TextDecoder } from "node:util";
import type { SpawnedProcess } from "./spawner.ts";

/**
 * A process's stdout and stderr as text, in the order they arrive. Each has a decoder of its own: a
 * character cut between two chunks of one goes on in that one, whatever the other says in between.
 * Call what it returns once the process ended, for a character that never got its end.
 */
export function readText(proc: SpawnedProcess, onText: (text: string) => void): () => void {
  const say = (text: string) => {
    if (text) onText(text);
  };
  const out = new TextDecoder("utf-8");
  const err = new TextDecoder("utf-8");
  proc.onStdout((chunk) => say(out.decode(chunk, { stream: true })));
  proc.onStderr((chunk) => say(err.decode(chunk, { stream: true })));
  return () => {
    say(out.decode());
    say(err.decode());
  };
}
