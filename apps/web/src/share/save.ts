// Where a shared page goes: the desktop shell's Save dialog, or a download in a browser (`pnpm
// dev:ui`), which can't say where the file went or open it.
import { SHELL_COMMANDS, ShellError, type ShellSavePage } from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";

/** A file name from a thread's title: what Windows and macOS both accept, and not too long. */
export function fileName(title: string): string {
  const clean = title
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it takes out
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/^[. ]+|[. ]+$/g, "");
  const name = /^(?:con|prn|aux|nul|com\d|lpt\d)?$/i.test(clean) ? `Thread ${clean}`.trim() : clean;
  return `${name}.html`;
}

export type Saved = { path: string | null };

/** Null when the user cancelled. */
export async function savePage(title: string, html: string): Promise<Saved | null> {
  const name = fileName(title);
  if (isTauri()) {
    const args: ShellSavePage = { name, html };
    const path = await invoke<string | null>(SHELL_COMMANDS.savePage, args);
    return path ? { path } : null;
  }
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { path: null };
}

export const openPage = (path: string) => invoke(SHELL_COMMANDS.openPage, { path });
export const revealPage = (path: string) => invoke(SHELL_COMMANDS.revealPath, { path });

/** The shell's own words for why it didn't work. */
export function shellFailure(err: unknown): string {
  const known = ShellError.safeParse(err);
  if (known.success) return known.data.message;
  return err instanceof Error ? err.message : String(err);
}
