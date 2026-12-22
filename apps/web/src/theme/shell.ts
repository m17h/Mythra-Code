import { SHELL_COMMANDS, type ShellWindowMode } from "@mythra/protocol";
import { invoke } from "@tauri-apps/api/core";
import type { Mode } from "./appearance.ts";
import { getAppearance, subscribeAppearance } from "./persist.ts";

/** Keeps the desktop window's own parts in the app's mode. main.tsx calls this once, in the shell. */
export function followMode(): void {
  let told: Mode | null = null;
  const tell = () => {
    const { mode } = getAppearance();
    if (mode === told) return;
    told = mode;
    // Without it only what the window draws itself stays in the other mode.
    invoke(SHELL_COMMANDS.windowMode, { mode } satisfies ShellWindowMode).catch(() => {});
  };
  tell();
  subscribeAppearance(tell);
}
