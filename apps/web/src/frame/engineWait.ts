// What the desktop app's start waits for, as the shell reports it: the last session's engine, which goes
// on after Quit › Wait until its agents are done. In a browser nothing reports it, and it stays null.
import { SHELL_COMMANDS, SHELL_EVENTS, ShellEngineWait } from "@mythra/protocol";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { newValue, useValue } from "../data/value.ts";

const wait = newValue<ShellEngineWait | null>(null);

export const useEngineWait = () => useValue(wait);

/** The work the user can still have stopped, or null: it's over, being stopped, or its engine is silent. */
export function stoppable(wait: ShellEngineWait | null) {
  return wait?.state === "finishing" && wait.activeWork > 0 && !wait.stopping ? wait : null;
}

export type LastWork = NonNullable<ReturnType<typeof stoppable>>;

export const stillGoing = (n: number) =>
  n === 1 ? "1 agent or command is" : `${n} agents or commands are`;

/** Has the last session's engine stop its work. What comes of it arrives as the wait changes. */
export const stopLastEngine = () => invoke(SHELL_COMMANDS.stopLastEngine);

export async function followEngineWait(): Promise<void> {
  let heard = false;
  const take = (payload: unknown) => {
    const next = ShellEngineWait.nullable().safeParse(payload);
    if (next.success) wait.set(next.data);
  };
  await listen<unknown>(SHELL_EVENTS.engineWait, (e) => {
    heard = true;
    take(e.payload);
  });
  // The wait mostly began before there was a page to hear of it.
  const now = await invoke(SHELL_COMMANDS.engineWait);
  if (!heard) take(now);
}
