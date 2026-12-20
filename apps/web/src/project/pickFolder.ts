// The desktop shell's native folder picker (`shell_pick_folder`). In a browser there's none, and
// Add project takes a typed path only.
import { SHELL_COMMANDS, type ShellPickFolder } from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";

export const canPickFolder = (): boolean => isTauri();

/** The folder the user chose, or null when they cancelled (or there's no picker). */
export async function pickFolder(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const args: ShellPickFolder = { title };
  return (await invoke<string | null>(SHELL_COMMANDS.pickFolder, args)) ?? null;
}
