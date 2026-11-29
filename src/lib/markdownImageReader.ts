import { invoke, isTauri } from "@tauri-apps/api/core";
import { sniffImageMime } from "./markdownImageSource";

/**
 * Reads an image file a message's Markdown points at on this computer.
 * `root` is the thread's project or worktree folder ("" when none), used only
 * for relative paths; `~/` is the home folder. The native side checks the
 * extension, the contents and a 25 MB cap (src-tauri/src/markdown_image.rs).
 */
export async function readLocalMarkdownImage(path: string, root: string): Promise<Blob> {
  if (!isTauri()) throw new Error("Local images can only be read in the desktop app.");
  const data = await invoke<ArrayBuffer>("read_markdown_image", { path, root: root || null });
  const bytes = new Uint8Array(data);
  return new Blob([bytes], { type: sniffImageMime(bytes, path) });
}
