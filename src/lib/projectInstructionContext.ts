import { invoke } from "@tauri-apps/api/core";
import type { Provider } from "../types";
import type { InstructionFileDescriptor } from "./instructionFiles";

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

export interface ProjectInstructionSelection {
  projectInstructionsEnabled: boolean;
  /** Older saved runs did not select CLAUDE.md. */
  projectClaudeInstructionsEnabled?: boolean;
}

/**
 * Cursor Agent loads AGENTS.md, CLAUDE.md, CLAUDE.local.md, .cursor/rules and
 * .cursorrules itself, from the working folder and every parent, so an app
 * copy would only duplicate them.
 */
export function providerReadsProjectInstructionFiles(provider: Provider): boolean {
  return provider === "cursor";
}

/** Resolve fresh project guidance only after authored skill resolution. Never persist this envelope. */
export async function appendProjectInstructionContext(
  prompt: string,
  projectPath: string | null | undefined,
  selection: ProjectInstructionSelection,
  assertCurrent: (() => void) | undefined,
  provider: Provider,
): Promise<string> {
  // No layer at all, not even "none": the files still reach the model through
  // the provider, and a copy an earlier snapshot carried is already replaced
  // by the next snapshot, which changes once this layer is gone.
  if (providerReadsProjectInstructionFiles(provider)) {
    assertCurrent?.();
    return prompt;
  }
  const historyKeepsSnapshots = providerKeepsInstructionSnapshots(provider);
  // A thread can move from a project into ordinary Chats. On providers whose
  // history keeps earlier snapshots, an explicit empty layer revokes them.
  const agentsEnabled = Boolean(projectPath) && selection.projectInstructionsEnabled === true;
  const claudeEnabled = Boolean(projectPath) && selection.projectClaudeInstructionsEnabled === true;

  assertCurrent?.();
  let files: InstructionFileDescriptor[] = [];
  try {
    if (agentsEnabled || claudeEnabled) {
      files = await invoke<InstructionFileDescriptor[]>("instruction_files_read_project", {
        projectPath,
        agentsEnabled,
        claudeEnabled,
      });
    }
  } catch (reason) {
    // Stop owns a preparation that was revoked during disk work, even when
    // that disk operation also failed. Never replace it with a read error.
    assertCurrent?.();
    throw reason;
  }
  assertCurrent?.();
  const selectedProviders = [agentsEnabled ? "codex" : null, claudeEnabled ? "claude" : null]
    .filter((provider): provider is InstructionFileDescriptor["provider"] => provider !== null);
  const sections: string[] = [];
  for (const provider of selectedProviders) {
    const name = provider === "codex" ? "AGENTS.md" : "CLAUDE.md";
    const matches = files.filter((file) => file.provider === provider);
    if (matches.length !== 1) throw new Error(`Could not prepare project ${name}: the instruction reader did not return one file result.`);
    const file = matches[0];
    if (file.status === "missing" || file.status === "empty") continue;
    if (file.status !== "ready" || typeof file.content !== "string") {
      const reason = file.status === "tooLarge"
        ? "the selected project instruction files exceed the combined 32 KB limit"
        : file.status === "invalidUtf8" ? "the file is not valid UTF-8 text"
          : file.status === "outsideProject" ? "the file resolves outside the project folder"
            : file.status === "notRegularFile" ? "the path is not a regular file"
              : file.status === "invalidPath" ? "the project path is invalid"
                : "the file could not be read";
      throw new Error(`Could not prepare project ${name}: ${reason}. Update the file or disable its discovery in Settings before starting this turn.`);
    }
    if (file.content.trim()) sections.push(`Project ${file.name} (${JSON.stringify(file.path)}):\n${file.content}`);
  }
  // The provider snapshot wrapper (Cursor) or developer-instruction preamble
  // (Codex) already says the latest snapshot replaces earlier ones, so this
  // layer needs no supersede header of its own; only an explicit "none".
  if (!sections.length && !historyKeepsSnapshots) return prompt;
  const guidance = sections.length ? sections.join("\n\n") : "Project instruction files: none.";
  return prompt ? `${prompt}\n\n${guidance}` : guidance;
}
