import { invoke } from "@tauri-apps/api/core";
import type { Provider } from "../types";
import { useTaskStore } from "./taskStore";
import type { InstructionFileDescriptor, InstructionFileFamily } from "./instructionFiles";

/**
 * Whether a provider keeps earlier instruction snapshots in conversation
 * history. Codex (developer-instruction overrides) and Cursor (user-message
 * snapshots) do, so their layers carry an explicit empty placeholder that
 * revokes an earlier copy. Claude gets the whole stack fresh each turn via
 * --append-system-prompt, so empty layers add nothing there.
 */
export function providerKeepsInstructionSnapshots(provider: Provider): boolean {
  return provider !== "claude";
}

/**
 * Cursor Agent loads AGENTS.md, CLAUDE.md, CLAUDE.local.md, .cursor/rules and
 * .cursorrules itself, from the working folder and every parent, so an app
 * copy of the project files would only duplicate them. It still gets the
 * global AGENTS layer, which it does not read on its own.
 */
export function providerReadsProjectInstructionFiles(provider: Provider): boolean {
  return provider === "cursor";
}

/** Claude reads the CLAUDE.md family; every other provider reads AGENTS.md. */
export function instructionFileFamily(provider: Provider): InstructionFileFamily {
  return provider === "claude" ? "claude" : "codex";
}

/** Older readers may omit `scope` / `importedBy`; treat them as optional here. */
type TurnInstructionFile = Omit<InstructionFileDescriptor, "scope" | "importedBy"> & Partial<Pick<InstructionFileDescriptor, "scope" | "importedBy">>;

function insideFolder(path: string, folder: string): boolean {
  const root = folder.replace(/[\\/]+$/, "");
  return path.length > root.length && path.startsWith(root) && /[\\/]/.test(path[root.length]);
}

function projectLabel(file: TurnInstructionFile, projectPath: string | null): string {
  if (projectPath && insideFolder(file.path, projectPath)) {
    return file.path.slice(projectPath.replace(/[\\/]+$/, "").length + 1).replace(/\\/g, "/");
  }
  return file.name;
}

function failureReason(file: TurnInstructionFile): string {
  switch (file.status) {
    case "tooLarge": return "the file is larger than the 128 KB per-file limit, or the instruction files together exceed 256 KB";
    case "invalidUtf8": return "the file is not valid UTF-8 or UTF-16 text";
    case "outsideProject": return "the file resolves outside the project folder";
    case "notRegularFile": return "the path is not a regular file";
    case "invalidPath": return "the instruction file path is invalid";
    default: return "the file could not be read";
  }
}

/** A Windows path without its `\\?\` long-path prefix, as people write it. */
function shownPath(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
}

/**
 * Read the provider's instruction files fresh from disk and append them to an
 * already resolved prompt. Always on: the files are the only authored
 * instruction source a turn receives. Never persist the result.
 *
 * Callers pass the skill-resolved (normally empty) app layer as `prompt`, so
 * the files lead the prompt, ahead of learned preferences and Mythra Code's
 * own guidance. `projectPath` is the turn's execution folder (project root or
 * the thread's worktree), or null for a chat. `savedProjectPath` is the
 * saved project folder: when the turn runs elsewhere (a thread worktree),
 * the native reader takes a missing CLAUDE.local.md or AGENTS.override.md
 * from it, since those are usually gitignored. The instructions editor
 * follows the same rule (worktreeProjectInstructionFileIO).
 *
 * A file that is too large, isn't text or can't be read is left out instead of blocking
 * every turn; `onSkipped` gets a short note for each file left out, which
 * callers show with `reportSkippedInstructionFiles` once the turn started.
 */
export async function appendInstructionFileContext(
  prompt: string,
  projectPath: string | null | undefined,
  provider: Provider,
  assertCurrent: (() => void) | undefined,
  onSkipped?: (warning: string) => void,
  savedProjectPath?: string | null,
): Promise<string> {
  const root = projectPath || null;
  assertCurrent?.();
  let files: TurnInstructionFile[];
  try {
    files = await invoke<TurnInstructionFile[]>("instruction_files_read_for_turn", {
      family: instructionFileFamily(provider),
      projectPath: root,
      includeProject: Boolean(root) && !providerReadsProjectInstructionFiles(provider),
      savedProjectPath: root && savedProjectPath && savedProjectPath !== root ? savedProjectPath : null,
    });
  } catch (reason) {
    // Stop owns a preparation that was revoked during disk work, even when
    // that disk operation also failed. Never replace it with a read error.
    assertCurrent?.();
    throw reason;
  }
  assertCurrent?.();
  if (!Array.isArray(files)) throw new Error("Could not prepare instruction files: the instruction reader returned no file list.");

  const sections: string[] = [];
  for (const file of files) {
    const imported = typeof file.importedBy === "string" && file.importedBy.length > 0;
    const scope = file.scope ?? (root && insideFolder(file.path, root) ? "project" : "global");
    if (file.status === "missing" || file.status === "empty") continue;
    if (file.status !== "ready" || typeof file.content !== "string") {
      const where = scope === "global"
        ? "Edit it in Settings → Instructions or on disk"
        : "Edit it from Project instructions in the top bar's … menu or on disk";
      // A broken import, or a main file that is too large, isn't text or
      // can't be read, is left out and the rest still applies. A project
      // folder that can't be opened arrives as `invalidPath` and still stops.
      if (imported || file.status === "tooLarge" || file.status === "invalidUtf8" || file.status === "unreadable") {
        const name = imported
          ? `${shownPath(file.path)} (imported by ${shownPath(file.importedBy!)})`
          : `The ${scope} instruction file ${shownPath(file.path)}`;
        // Network and device paths have their own native explanation.
        const note = file.status === "invalidPath" && file.error ? `${name} was not sent. ${file.error}` : `${name} was not sent: ${failureReason(file)}.`;
        onSkipped?.(`${note} ${where}.`);
        continue;
      }
      throw new Error(`Could not prepare the ${scope} instruction file ${shownPath(file.path)}: ${failureReason(file)}. ${where}, then send again.`);
    }
    if (!file.content.trim()) continue;
    const heading = imported
      ? `Imported from ${shownPath(file.path)} (by ${shownPath(file.importedBy!)}):`
      : scope === "global"
        ? `Global instructions (${shownPath(file.path)}):`
        : `Project instructions (${projectLabel(file, root)}):`;
    sections.push(`${heading}\n${file.content}`);
  }
  // The provider snapshot wrapper (Cursor) or developer-instruction preamble
  // (Codex) already says the latest snapshot replaces earlier ones, so this
  // layer needs no supersede header of its own; only an explicit "none".
  if (!sections.length && !providerKeepsInstructionSnapshots(provider)) return prompt;
  const guidance = sections.length ? sections.join("\n\n") : "Instruction files: none.";
  return prompt ? `${prompt}\n\n${guidance}` : guidance;
}

/** Shows the instruction files a turn left out as warnings in its thread. */
export function reportSkippedInstructionFiles(threadId: string, warnings: readonly string[], turnId?: string): void {
  warnings.forEach((detail, index) => useTaskStore.getState().upsertActivity(threadId, {
    id: `instruction-file-skipped-${turnId ?? crypto.randomUUID()}-${index}`,
    kind: "warning",
    title: "Instruction file not sent",
    detail,
    ...(turnId ? { turnId } : {}),
  }));
}

/** Short description of which files a turn reads, for the prompt audit. */
export function instructionFilesAuditLabel(provider: Provider, inProject: boolean): string {
  const family = instructionFileFamily(provider) === "claude" ? "CLAUDE.md" : "AGENTS.md";
  if (!inProject) return `global ${family} · read each turn`;
  if (providerReadsProjectInstructionFiles(provider)) return `global ${family} · Cursor reads project files itself`;
  return provider === "claude"
    ? "global CLAUDE.md + project CLAUDE.md, CLAUDE.local.md · read each turn"
    : "global AGENTS.md + project AGENTS.md · read each turn";
}
