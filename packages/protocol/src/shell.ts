// The desktop shell's contract with the web view it hosts (M2.12): the Tauri commands the web view
// may invoke and the events the shell emits. It isn't part of the engine protocol, so it never
// bumps PROTOCOL_VERSION. The Rust side is apps/desktop/src-tauri; its tests check the payloads
// against fixtures/v1/shell/.
import { z } from "zod";
import { ProjectId, ReceiptId, ThreadId } from "./ids.ts";

/** Events the shell emits to the main web view (`listen` from `@tauri-apps/api/event`). */
export const SHELL_EVENTS = {
  /**
   * No payload. The user clicked a notification: call `takeNavigation` for what it's about. The window
   * opens right after this.
   */
  navigate: "mythra:navigate",
  /** Payload `ShellWindowState`, each time it changes. */
  window: "mythra:window",
  /** Payload `ShellEngineWait` or null, each time it changes. */
  engineWait: "mythra:engine-wait",
} as const;

/**
 * Who draws the window's frame. On Windows the shell creates the main window without a title bar
 * and defines `globalThis[SHELL_CHROME_GLOBAL] = "app"` before any page script runs: the web view
 * then draws the caption buttons in `--caption-zone`, drags the window from its top bars and calls
 * the `window*` commands (layout.md › Platform). On macOS it's `"mac"`: the page drags the window the
 * same way and leaves `--lights-zone` free for the system's own buttons. Absent (a browser): the frame
 * is native.
 */
export const SHELL_CHROME_GLOBAL = "__MYTHRA_CHROME__";

/**
 * Where agent visuals load their sandboxed frame from (protocol.md §5.5a). The shell serves a fixed
 * host page on a scheme of its own and defines `globalThis[SHELL_FRAME_ORIGIN_GLOBAL]` as that
 * scheme's origin before any page script runs: `http://mythra-frame.localhost` on Windows (WebView2
 * serves a custom scheme as `http://<scheme>.localhost`), `mythra-frame://localhost` on macOS.
 * Absent (a browser): visuals fall back to `srcdoc`.
 */
export const SHELL_FRAME_ORIGIN_GLOBAL = "__MYTHRA_FRAME_ORIGIN__";

export const ShellNavigateReason = z.enum(["needsYou", "checksFailed", "finished", "followUp"]);
export type ShellNavigateReason = z.infer<typeof ShellNavigateReason>;

/** What a clicked notification is about: the thread, or its Receipt when there's a `receiptId`. */
export const ShellNavigate = z.object({
  projectId: ProjectId,
  threadId: ThreadId,
  reason: ShellNavigateReason,
  /** The Desk entry, or the finished work, the notification came from. */
  deskEntryId: z.string(),
  /** The Receipt with the finished run's changes and checks. */
  receiptId: ReceiptId.optional(),
});
export type ShellNavigate = z.infer<typeof ShellNavigate>;

/** Tauri commands the web view may invoke, with their argument schemas. */
export const SHELL_COMMANDS = {
  /** No args; returns the engine connection and a single-use ticket. */
  engineConnection: "engine_connection",
  /** No args; returns `ShellEngineWait`, or null when no start is held up. */
  engineWait: "shell_engine_wait",
  /**
   * No args. Has the engine `engineWait` is about stop its work and exit, as Quit › Stop does; does
   * nothing when it's gone. Call once the user confirmed. Rejects when that engine can't be reached.
   */
  stopLastEngine: "shell_stop_last_engine",
  /**
   * Args `ShellActiveThread`. Call on every route change, with `null` when no thread is shown. The
   * shell doesn't notify about the thread the focused window shows.
   */
  setActiveThread: "shell_set_active_thread",
  /**
   * No args; returns `ShellNavigate` for the notification clicked last, once, else null. Call when the
   * page starts and on each `navigate` event: a click can come before there's a page to hear it.
   */
  takeNavigation: "shell_take_navigation",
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
  /**
   * Args `ShellSavePage`. Asks where to save the page (the native Save dialog, in Downloads) and
   * writes it; resolves to its absolute path, or null when the user cancels. Rejects with a
   * `ShellError` when it can't be written.
   */
  savePage: "shell_save_page",
  /**
   * No args. Lets the next window another program opens come in front of this one. Call just before
   * asking the engine to open something: Windows takes no such request from the engine itself.
   */
  allowForeground: "shell_allow_foreground",
  /** Args `ShellOpenPath`: a page `savePage` wrote since the app started. Opens it in the browser. */
  openPage: "shell_open_page",
  /** No args; returns `ShellUpdates`, or null in a build without an update feed (dev, beta). */
  updates: "shell_updates",
  /**
   * No args. Asks the update feed now, then returns what `updates` does. Rejects with a sentence
   * for the user when the feed doesn't answer.
   */
  checkForUpdates: "shell_check_for_updates",
  /**
   * No args. Offers the newer version, like the tray's entry: the shell asks, downloads it, waits
   * for running agents or stops them as the user chooses, and restarts into it.
   */
  update: "shell_update",
  /** No args; returns `ShellWindowState`. */
  windowState: "shell_window_state",
  /** No args. This and the window commands below are for when the app draws the frame. */
  windowMinimize: "shell_window_minimize",
  /** No args. Brings the window to the front: the browser is done with a sign-in. */
  windowShow: "shell_window_show",
  /** No args. Maximizes the window, or restores it when it's maximized. */
  windowToggleMaximize: "shell_window_toggle_maximize",
  /**
   * No args. Like any other close: hide to the tray or quit (`settings.window.onClose`). Before it
   * quits with agents at work, the shell asks: leave them running, stop them, or cancel.
   */
  windowClose: "shell_window_close",
  /**
   * No args. Call on a left-button press in a top bar's empty space: the system moves the window
   * until the button is released, snapping included.
   */
  windowStartDrag: "shell_window_start_drag",
  /**
   * Args `ShellCaptionLayout`: where the app drew the maximize button, so the shell can lay
   * Windows 11's Snap Layouts target over it. `maximize: null` when the buttons are gone.
   */
  windowCaption: "shell_window_caption",
  /**
   * Args `ShellWindowMode`. The mode the page is drawn in (Settings › Appearance), when it starts and
   * when it changes: the window's own parts follow it, never the OS, and the next window opens in it.
   */
  windowMode: "shell_window_mode",
} as const;

/**
 * What holds up the start of this session's engine: the last one, which there's only one of at a time.
 * `engineConnection` answers once it's over.
 */
export const ShellEngineWait = z.discriminatedUnion("state", [
  /** It goes on until its work is done (Quit › Wait), then the app does. As it reports it itself. */
  z.object({
    state: z.literal("finishing"),
    activeWork: z.int().min(0),
    /** Questions and approvals nobody can answer any more: that engine lets no window in. */
    openRequests: z.int().min(0),
    /** The user had it stop its work (`stopLastEngine`). */
    stopping: z.boolean(),
  }),
  /** It runs and answers nothing. Only the end of its process helps. */
  z.object({ state: z.literal("notAnswering") }),
]);
export type ShellEngineWait = z.infer<typeof ShellEngineWait>;

/** The main window: whether it's open, and what the app-drawn caption buttons need. */
export const ShellWindowState = z.object({
  /**
   * The window is open, minimized or not. False once it went to the tray, where the page lives on;
   * true again when the user opens it. The app then opens on the Inbox if something is new there.
   */
  shown: z.boolean(),
  /**
   * The user has the window in front of them: not minimized, in the tray or behind another program.
   * The page can't tell by itself in WebView2 (PLATFORM-048).
   */
  inFront: z.boolean(),
  maximized: z.boolean(),
  /** macOS: the window fills a space of its own, and its buttons are gone. */
  fullscreen: z.boolean(),
  /**
   * The pointer is over the maximize button, or pressing it. The shell's Snap Layouts target lies
   * over that button and gets the pointer instead of the web view, so the shell reports both.
   */
  maximizeHover: z.boolean(),
  maximizePressed: z.boolean(),
});
export type ShellWindowState = z.infer<typeof ShellWindowState>;

/** A caption button, in CSS px from the window's top-right corner, which it moves with. */
export const ShellCaptionRect = z.object({
  right: z.number().min(0).max(4096),
  top: z.number().min(0).max(4096),
  width: z.number().positive().max(512),
  height: z.number().positive().max(512),
});
export type ShellCaptionRect = z.infer<typeof ShellCaptionRect>;

export const ShellCaptionLayout = z.object({ maximize: ShellCaptionRect.nullable() });
export type ShellCaptionLayout = z.infer<typeof ShellCaptionLayout>;

export const ShellWindowMode = z.object({ mode: z.enum(["light", "dark"]) });
export type ShellWindowMode = z.infer<typeof ShellWindowMode>;

export const ShellActiveThread = z.object({
  threadId: ThreadId.nullable(),
  /** Its Receipt covers the conversation, so a request can't be seen or answered here. */
  receipt: z.boolean().optional(),
});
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

/** A thread as one self-contained HTML file (Share), and the name the Save dialog starts with. */
export const ShellSavePage = z.object({ name: z.string().min(1).max(200), html: z.string() });
export type ShellSavePage = z.infer<typeof ShellSavePage>;

export const ShellUpdates = z.object({
  /** This build's version. */
  current: z.string(),
  /** The newer version the last check found. */
  available: z.string().nullable(),
});
export type ShellUpdates = z.infer<typeof ShellUpdates>;

/** What the open and save commands reject with. */
export const ShellError = z.object({
  code: z.enum([
    "notAbsolute",
    "notFound",
    "invalidPath",
    "invalidUrl",
    "launchFailed",
    "saveFailed",
  ]),
  message: z.string(),
});
export type ShellError = z.infer<typeof ShellError>;
