import { invoke } from "@tauri-apps/api/core";
import type { AppSettings, ProjectOverrides, PromptProfile, Provider } from "../types";

/** The instruction file family: CLAUDE.md files for Claude, AGENTS.md files for everything else. */
export type InstructionFileFamily = "codex" | "claude";

export interface InstructionFileDescriptor {
  /** File family, not the chat provider: "codex" is AGENTS.md, "claude" is CLAUDE.md. */
  provider: InstructionFileFamily;
  /** Global files live in the CLI config folder; project files in the project root. Always set by the native commands. */
  scope?: "global" | "project";
  /** Absolute path of the file that imported this one; null for main files. Always set by the native commands. */
  importedBy?: string | null;
  path: string;
  name: string;
  content: string | null;
  status: "ready" | "missing" | "empty" | "unreadable" | "tooLarge" | "invalidUtf8" | "invalidPath" | "outsideProject" | "notRegularFile";
  error: string | null;
  /** Opaque revision of the source file, including identity and metadata. */
  revision: string | null;
}

/** Per-file write limit, matching the native commands. */
export const MAX_INSTRUCTION_FILE_BYTES = 128 * 1024;

/** Which chat providers read each file family. Cursor reads project files itself. */
export const INSTRUCTION_FAMILY_PROVIDERS: Record<InstructionFileFamily, { global: Provider[]; project: Provider[] }> = {
  claude: { global: ["claude"], project: ["claude"] },
  codex: { global: ["openai", "openai_custom", "openrouter", "lmstudio", "cursor"], project: ["openai", "openai_custom", "openrouter", "lmstudio"] },
};

export const PROVIDER_DISPLAY_NAMES: Record<Provider, string> = {
  openai: "OpenAI",
  openai_custom: "OpenAI Experimental",
  openrouter: "OpenRouter",
  lmstudio: "LM Studio",
  claude: "Claude",
  cursor: "Cursor",
};

export function instructionFileName(file: Pick<InstructionFileDescriptor, "path" | "provider">): string {
  return file.path.split(/[\\/]/).pop() || (file.provider === "codex" ? "AGENTS.md" : "CLAUDE.md");
}

/** Whether the native create accepts this file: the global CLAUDE.md or
 * AGENTS.md, or AGENTS.md, CLAUDE.md or CLAUDE.local.md at a project root.
 * Never AGENTS.override.md or a project's .claude/CLAUDE.md. */
export function instructionFileCreatable(file: Pick<InstructionFileDescriptor, "path" | "provider" | "scope" | "name">): boolean {
  if (file.scope === "global") return instructionFileName(file) === (file.provider === "codex" ? "AGENTS.md" : "CLAUDE.md");
  // Judge project files by their path relative to the project, never by the
  // absolute path: a project folder that is itself named ".claude" must not
  // make its root CLAUDE.md look like the nested fallback. Remote paths are
  // already relative; local descriptors carry the relative path as `name`.
  const absolute = /^([\\/]|[A-Za-z]:)/.test(file.path);
  const relative = (absolute ? file.name : file.path).replace(/\\/g, "/");
  return file.provider === "codex" ? relative === "AGENTS.md" : relative === "CLAUDE.md" || relative === "CLAUDE.local.md";
}

// ---- Native commands -------------------------------------------------------

export function discoverGlobalInstructionFiles(): Promise<InstructionFileDescriptor[]> {
  return invoke<InstructionFileDescriptor[]>("instruction_files_discover_globals");
}

export function instructionFileIsEditable(file: InstructionFileDescriptor): boolean {
  return (file.status === "ready" || file.status === "empty") && file.content !== null && Boolean(file.revision);
}

/** Reread this authorized global target even if an empty override is no longer selected. */
export function readGlobalInstructionFile(file: InstructionFileDescriptor): Promise<InstructionFileDescriptor> {
  return invoke<InstructionFileDescriptor>("instruction_files_read_global", {
    provider: file.provider,
    path: file.path,
  });
}

export function saveGlobalInstructionFile(file: InstructionFileDescriptor, content: string): Promise<InstructionFileDescriptor> {
  return invoke<InstructionFileDescriptor>("instruction_files_save_global", {
    provider: file.provider,
    path: file.path,
    content,
    expectedRevision: file.revision,
  });
}

/** Exclusive create of the global CLAUDE.md or AGENTS.md; an existing file is a conflict. */
export function createGlobalInstructionFile(provider: InstructionFileFamily, content: string): Promise<InstructionFileDescriptor> {
  return invoke<InstructionFileDescriptor>("instruction_files_create_global", { provider, content });
}

/** The project's editable files, always three in order: AGENTS, CLAUDE, CLAUDE.local. */
export function discoverProjectInstructionFiles(projectPath: string): Promise<InstructionFileDescriptor[]> {
  return invoke<InstructionFileDescriptor[]>("instruction_files_discover_project", { projectPath });
}

export function readProjectInstructionFile(projectPath: string, file: Pick<InstructionFileDescriptor, "provider" | "path">): Promise<InstructionFileDescriptor> {
  return invoke<InstructionFileDescriptor>("instruction_files_read_project_file", {
    projectPath,
    provider: file.provider,
    path: file.path,
  });
}

export function saveProjectInstructionFile(projectPath: string, file: InstructionFileDescriptor, content: string): Promise<InstructionFileDescriptor> {
  return invoke<InstructionFileDescriptor>("instruction_files_save_project", {
    projectPath,
    provider: file.provider,
    path: file.path,
    content,
    expectedRevision: file.revision,
  });
}

export function createProjectInstructionFile(projectPath: string, provider: InstructionFileFamily, path: string, content: string): Promise<InstructionFileDescriptor> {
  return invoke<InstructionFileDescriptor>("instruction_files_create_project", { projectPath, provider, path, content });
}

// ---- Editor IO -------------------------------------------------------------

/**
 * How an instruction file editor reads and writes. Injected so the same editor
 * works for global files, local project files and, later, a remote host.
 */
export interface InstructionFileIO {
  /** Identifies the source (machine and scope) so retained drafts never cross between sources. */
  key: string;
  read(file: InstructionFileDescriptor): Promise<InstructionFileDescriptor>;
  save(file: InstructionFileDescriptor, content: string): Promise<InstructionFileDescriptor>;
  /** Exclusive create for a missing file. Without it, a missing file can't be created here. */
  create?(provider: InstructionFileFamily, path: string, content: string): Promise<InstructionFileDescriptor>;
  /** Show the file in the system file manager, where that is possible. */
  reveal?(file: InstructionFileDescriptor): void;
}

export interface ProjectInstructionFileIO extends InstructionFileIO {
  /** Project root as the source names it, for showing paths relative to it. */
  root: string;
  discover(): Promise<InstructionFileDescriptor[]>;
  /** A file's shown name, when a path relative to `root` would not do. */
  displayName?(file: InstructionFileDescriptor): string | undefined;
}

export const globalInstructionFileIO: InstructionFileIO = {
  key: "local:global",
  read: readGlobalInstructionFile,
  save: saveGlobalInstructionFile,
  create: (provider, _path, content) => createGlobalInstructionFile(provider, content),
};

export function localProjectInstructionFileIO(projectPath: string, reveal?: (file: InstructionFileDescriptor) => void): ProjectInstructionFileIO {
  return {
    key: `local:project:${projectPath}`,
    root: projectPath,
    discover: () => discoverProjectInstructionFiles(projectPath),
    read: (file) => readProjectInstructionFile(projectPath, file),
    save: (file, content) => saveProjectInstructionFile(projectPath, file, content),
    create: (provider, path, content) => createProjectInstructionFile(projectPath, provider, path, content),
    ...(reveal ? { reveal } : {}),
  };
}

/**
 * Project instructions for a thread that runs in its own worktree, as its
 * turns read them (src-tauri instruction_files.rs, read_for_turn_sync):
 * CLAUDE.md and AGENTS.md from the worktree, which has its own tracked
 * copies, and CLAUDE.local.md or AGENTS.override.md from the project folder
 * when the worktree has none, since those are usually gitignored and a new
 * worktree starts without them. Each file is read and written through the
 * folder it came from.
 */
export function worktreeProjectInstructionFileIO(projectPath: string, worktreePath: string, reveal?: (file: InstructionFileDescriptor) => void): ProjectInstructionFileIO {
  const worktree = localProjectInstructionFileIO(worktreePath, reveal);
  const project = localProjectInstructionFileIO(projectPath, reveal);
  const owners = new Map<string, ProjectInstructionFileIO>();
  const owner = (path: string) => owners.get(path) ?? worktree;
  const own = (source: ProjectInstructionFileIO) => (file: InstructionFileDescriptor) => { owners.set(file.path, source); return file; };
  const present = (file: InstructionFileDescriptor | undefined) => Boolean(file && file.status !== "missing" && file.status !== "empty");
  return {
    key: `local:worktree:${projectPath}\u0000${worktreePath}`,
    root: worktreePath,
    discover: async () => {
      const [inWorktree, inProject] = await Promise.all([worktree.discover(), project.discover()]);
      const fromProject = (file: InstructionFileDescriptor) => {
        const name = instructionFileName(file);
        const shared = inProject.find((candidate) => candidate.provider === file.provider && instructionFileName(candidate) === (name === "CLAUDE.local.md" ? name : "AGENTS.override.md"));
        if (name === "CLAUDE.local.md") return file.status === "missing" ? shared : undefined;
        return file.provider === "codex" && name !== "AGENTS.override.md" && present(shared) ? shared : undefined;
      };
      owners.clear();
      return inWorktree.map((file) => {
        const shared = fromProject(file);
        return shared ? own(project)(shared) : own(worktree)(file);
      });
    },
    read: async (file) => own(owner(file.path))(await owner(file.path).read(file)),
    save: async (file, content) => own(owner(file.path))(await owner(file.path).save(file, content)),
    create: async (provider, path, content) => own(owner(path))(await owner(path).create!(provider, path, content)),
    displayName: (file) => owners.get(file.path) === project ? `${instructionFileName(file)} (project folder)` : undefined,
    ...(reveal ? { reveal } : {}),
  };
}

const instructionFileFlushers = new Set<() => Promise<void>>();

export function registerInstructionFileFlusher(flush: () => Promise<void>): () => void {
  let mounted = true;
  const registered = async () => {
    await flush();
    // An unmounted owner remains accountable until its final draft is resolved.
    if (!mounted) instructionFileFlushers.delete(registered);
  };
  instructionFileFlushers.add(registered);
  return () => {
    mounted = false;
    void registered().catch(() => {});
  };
}

/** Normal app close uses the existing close-flush lifecycle to finish the final edit. */
export async function flushPendingInstructionFileEdits(): Promise<void> {
  const results = await Promise.allSettled([...instructionFileFlushers].map((flush) => flush()));
  if (results.some((result) => result.status === "rejected")) {
    throw new Error("An instruction file needs attention. Reopen Settings → Instructions or the project's instructions to resolve its save state.");
  }
}

export function instructionFileStatusLabel(file: InstructionFileDescriptor): string {
  switch (file.status) {
    case "ready": {
      const count = file.content?.length ?? 0;
      return `${count.toLocaleString()} character${count === 1 ? "" : "s"}`;
    }
    case "missing": return "Not created yet";
    case "empty": return "Empty";
    case "tooLarge": return "Over the 128 KB limit. Shorten it, then refresh.";
    case "invalidUtf8": return "Not UTF-8 text. Save it as UTF-8, then refresh.";
    case "notRegularFile": return "This path is not a regular file.";
    case "invalidPath": return "The instruction path is invalid.";
    case "outsideProject": return "This path is outside the project folder.";
    case "unreadable": return "Couldn't read this file. Check file access, then refresh.";
  }
}

// ---- Text from earlier versions --------------------------------------------

/** A piece of app-stored instruction text that earlier versions sent and this one doesn't. */
export interface LegacyInstructionBlock {
  id: string;
  label: string;
  detail?: string;
  /** What Claude used to receive from this block. */
  claudeText: string;
  /** What the other providers used to receive from this block. */
  codexText: string;
  /** Everything in the block, for copying. */
  copyText: string;
}

function joinLayers(...layers: Array<string | undefined>): string {
  return layers.map((layer) => layer?.trim() ?? "").filter(Boolean).join("\n\n");
}

function labelledLayers(parts: Array<[string, string | undefined]>): string {
  const filled = parts.filter(([, text]) => text?.trim());
  if (filled.length === 1) return filled[0]![1]!.trim();
  return filled.map(([label, text]) => `${label}:\n${text!.trim()}`).join("\n\n");
}

/** App-wide text: the three prompt layers and saved prompt profiles. */
export function legacyGlobalInstructionBlocks(settings: Pick<AppSettings, "systemPrompt" | "codexSystemPrompt" | "claudeSystemPrompt">, profiles: readonly PromptProfile[]): LegacyInstructionBlock[] {
  const blocks: LegacyInstructionBlock[] = [];
  const shared = settings.systemPrompt?.trim() ?? "";
  if (shared) blocks.push({ id: "settings:systemPrompt", label: "Every provider", detail: "App-wide instructions", claudeText: shared, codexText: shared, copyText: shared });
  const codex = settings.codexSystemPrompt?.trim() ?? "";
  if (codex) blocks.push({ id: "settings:codexSystemPrompt", label: "OpenAI", detail: "OpenAI-only instructions", claudeText: codex, codexText: codex, copyText: codex });
  const claude = settings.claudeSystemPrompt?.trim() ?? "";
  if (claude) blocks.push({ id: "settings:claudeSystemPrompt", label: "Claude", detail: "Claude-only instructions", claudeText: claude, codexText: claude, copyText: claude });
  for (const profile of profiles) {
    const copyText = labelledLayers([["Every provider", profile.prompt], ["OpenAI", profile.codexPrompt], ["Claude", profile.claudePrompt]]);
    if (!copyText) continue;
    blocks.push({
      id: `profile:${profile.id}`,
      label: profile.name || "Untitled profile",
      detail: profile.source ? `Saved copy of ${profile.source.path}` : "Saved prompt profile",
      claudeText: joinLayers(profile.prompt, profile.claudePrompt),
      codexText: joinLayers(profile.prompt, profile.codexPrompt),
      copyText,
    });
  }
  return blocks;
}

/** Clears one app-wide legacy block from the settings draft. */
export function clearLegacyGlobalSetting(settings: AppSettings, blockId: string): AppSettings {
  if (blockId === "settings:systemPrompt") return { ...settings, systemPrompt: "", promptProfileId: "" };
  if (blockId === "settings:codexSystemPrompt") return { ...settings, codexSystemPrompt: "", promptProfileId: "" };
  if (blockId === "settings:claudeSystemPrompt") return { ...settings, claudeSystemPrompt: "", promptProfileId: "" };
  const profileId = blockId.startsWith("profile:") ? blockId.slice("profile:".length) : "";
  return profileId && settings.promptProfileId === profileId ? { ...settings, promptProfileId: "" } : settings;
}

export type LegacyProjectPromptTarget = { kind: "prompt" } | { kind: "profile"; id: string };

/** A project's own text: its custom prompt and saved project profiles. */
export function legacyProjectInstructionBlocks(overrides: ProjectOverrides | undefined): Array<LegacyInstructionBlock & { target: LegacyProjectPromptTarget }> {
  if (!overrides) return [];
  const blocks: Array<LegacyInstructionBlock & { target: LegacyProjectPromptTarget }> = [];
  const prompt = overrides.systemPrompt?.trim() ?? "";
  if (prompt) blocks.push({
    id: "project:prompt",
    label: "Project prompt",
    detail: overrides.systemPromptMode === "append" ? "Added after the app-wide instructions" : "Replaced the app-wide instructions",
    claudeText: prompt,
    codexText: prompt,
    copyText: prompt,
    target: { kind: "prompt" },
  });
  for (const profile of overrides.systemPromptProfiles ?? []) {
    const text = profile.prompt?.trim() ?? "";
    if (!text || (prompt && text === prompt)) continue;
    blocks.push({ id: `project:profile:${profile.id}`, label: profile.name || "Untitled profile", detail: "Saved project profile", claudeText: text, codexText: text, copyText: text, target: { kind: "profile", id: profile.id } });
  }
  return blocks;
}

/**
 * Removes retired project prompt text. Deleting the prompt also removes a
 * saved profile holding the same text, since the card showed them as one.
 */
export function clearLegacyProjectPrompt(overrides: ProjectOverrides | undefined, target: LegacyProjectPromptTarget): ProjectOverrides | undefined {
  if (!overrides) return overrides;
  const next: ProjectOverrides = { ...overrides };
  if (target.kind === "prompt") {
    const prompt = next.systemPrompt?.trim();
    delete next.systemPrompt;
    delete next.systemPromptMode;
    delete next.systemPromptProfileId;
    if (prompt && next.systemPromptProfiles) next.systemPromptProfiles = next.systemPromptProfiles.filter((profile) => profile.prompt?.trim() !== prompt);
  } else {
    if (next.systemPromptProfiles) next.systemPromptProfiles = next.systemPromptProfiles.filter((profile) => profile.id !== target.id);
    if (next.systemPromptProfileId === target.id) delete next.systemPromptProfileId;
  }
  if (next.systemPromptProfiles && !next.systemPromptProfiles.length) delete next.systemPromptProfiles;
  return Object.keys(next).length ? next : undefined;
}

/** Text appended to an instruction file, separated from what's already there. */
export function appendInstructionText(existing: string, text: string): string {
  const addition = text.trim();
  if (!addition) return existing;
  const base = existing.replace(/\s+$/, "");
  return base ? `${base}\n\n${addition}\n` : `${addition}\n`;
}
