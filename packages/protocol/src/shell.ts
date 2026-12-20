// The desktop shell's contract with the web view it hosts (M2.12): the Tauri commands the web view
// may invoke and the events the shell emits. It isn't part of the engine protocol, so it never
// bumps PROTOCOL_VERSION. The Rust side is apps/desktop/src-tauri; its tests check the payloads
// against fixtures/v1/shell/.
import { z } from "zod";
import { ProjectId, ThreadId } from "./ids.ts";

/** Events the shell emits to the main web view (`listen` from `@tauri-apps/api/event`). */
export const SHELL_EVENTS = {
  /** Payload `ShellNavigate`. The user clicked a notification; the window is already focused. */
  navigate: "mythra:navigate",
} as const;

export const ShellNavigateReason = z.enum(["needsYou", "checksFailed", "finished", "followUp"]);
export type ShellNavigateReason = z.infer<typeof ShellNavigateReason>;

export const ShellNavigate = z.object({
  projectId: ProjectId,
  threadId: ThreadId,
  reason: ShellNavigateReason,
  /** The Desk entry the notification came from. */
  deskEntryId: z.string(),
});
export type ShellNavigate = z.infer<typeof ShellNavigate>;

/** Tauri commands the web view may invoke, with their argument schemas. */
export const SHELL_COMMANDS = {
  /** No args; returns the engine connection and a single-use ticket. */
  engineConnection: "engine_connection",
  /**
   * Args `ShellActiveThread`. Call on every route change, with `null` when no thread is shown. The
   * shell doesn't notify about the thread the focused window shows.
   */
  setActiveThread: "shell_set_active_thread",
  /** Args `ShellOpenInEditor`. The editor is `settings.editor.command`, else one found on PATH. */
  openInEditor: "shell_open_in_editor",
  /** Args `ShellOpenPath` (a folder). The shell is `settings.terminal.shell`, else the default. */
  openTerminal: "shell_open_terminal",
  /** Args `ShellOpenPath`. Shows the file or folder in Explorer (Finder on macOS). */
  revealPath: "shell_reveal_path",
  /** Args `ShellOpenUrl`. Opens an http(s) URL in the user's default browser. */
  openUrl: "shell_open_url",
  /**
   * Args `ShellPickFolder`. The native folder picker over the window; resolves to the chosen
   * folder's absolute path, or null when the user cancels. Never rejects.
   */
  pickFolder: "shell_pick_folder",
} as const;

export const ShellActiveThread = z.object({ threadId: ThreadId.nullable() });
export type ShellActiveThread = z.infer<typeof ShellActiveThread>;

/** `path` is absolute and must exist. A `path:line[:column]` suffix is accepted too. */
export const ShellOpenInEditor = z.object({
  path: z.string().min(1),
  line: z.int().positive().optional(),
  column: z.int().positive().optional(),
});
export type ShellOpenInEditor = z.infer<typeof ShellOpenInEditor>;

export const ShellOpenPath = z.object({ path: z.string().min(1) });
export type ShellOpenPath = z.infer<typeof ShellOpenPath>;

/** Only http and https; no whitespace, quotes or control characters (they never reach a program). */
export const ShellOpenUrl = z.object({
  url: z
    .string()
    .max(2048)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
    .regex(/^https?:\/\/[^\s"<>\\^`{|}\x00-\x1f\x7f]+$/i),
});
export type ShellOpenUrl = z.infer<typeof ShellOpenUrl>;

export const ShellPickFolder = z.object({ title: z.string().max(200).optional() });
export type ShellPickFolder = z.infer<typeof ShellPickFolder>;

/** What the open commands reject with. */
export const ShellError = z.object({
  code: z.enum(["notAbsolute", "notFound", "invalidPath", "invalidUrl", "launchFailed"]),
  message: z.string(),
});
export type ShellError = z.infer<typeof ShellError>;
