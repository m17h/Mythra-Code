// What the desktop app's start waits for, as the shell reports it: the last session's engine, which goes
// on after Quit › Wait until its agents are done. In a browser nothing reports it, and it stays null.
import { SHELL_COMMANDS, SHELL_EVENTS, ShellEngineWait } from "@mythra/protocol";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { newValue, useValue } from "../data/value.ts";

const wait = newValue<ShellEngineWait | null>(null);

export const useEngineWait = () => useValue(wait);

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
