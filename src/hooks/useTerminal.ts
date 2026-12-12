import { useCallback, useReducer, useRef, type MutableRefObject } from "react";
import { rpc } from "../lib/codex";
import { friendlyError } from "../lib/errors";
import { shellCommand } from "../lib/shellCommand";
import { suggestedOrigin } from "../lib/projectPreview";
import { commandSandbox } from "../lib/turnConfig";
import { sanitizeTerminalTimeoutMinutes } from "../lib/appConfig";
import { createTerminalSnapshotSanitizer, terminalSnapshotLimit, terminalSnapshotPrefix, terminalSnapshotTail, terminalSnapshotText, type ProjectTerminalSnapshot } from "../lib/terminalSnapshot";
import type { PermissionMode } from "../types";

/**
 * Upper bound on a single retained chunk. Keeps the chunk list short (a few
 * dozen entries even at the largest scrollback) so trimming its head stays
 * cheap, without ever copying a large buffer.
 */
const MAX_CHUNK_LENGTH = 8192;
const DEFAULT_SCROLLBACK_CHARACTERS = 100_000;
const MAX_SCROLLBACK_CHARACTERS = 500_000;

/**
 * How many idle execution paths keep their scrollback. Every project the user
 * visits would otherwise hold a full scrollback buffer for the life of the
 * session. Sessions that are still running are never evicted.
 */
const MAX_IDLE_SESSIONS = 6;

/**
 * Completed processes can emit a final buffered delta after their RPC settles.
 * Keep a small routing history so that late output still lands in the project
 * that launched it rather than whichever project is selected at that moment.
 */
const MAX_PROCESS_ROUTES = 32;

export interface TerminalOutputStore {
  /**
   * Total characters ever appended. Monotonic, so it doubles as the cursor
   * consumers hand back to `read` and as an "is there any output yet?" check.
   */
  appendedLength: () => number;
  /**
   * Everything appended after `cursor`, plus the cursor to pass in next time.
   * A cursor older than the retained window resumes at the oldest retained
   * character rather than silently returning nothing.
   */
  read: (cursor: number) => { text: string; cursor: number };
  /**
   * Increments whenever the buffer is discarded (Clear). Consumers that hold a
   * cursor reset it and repaint from scratch instead of appending to stale
   * output they can no longer reconcile.
   */
  generation: () => number;
  subscribe: (listener: () => void) => () => void;
}

/** A command running in some project, used to label it wherever it is shown. */
export interface RunningTerminalCommand {
  /** Execution path that owns the run. */
  scope: string;
  command: string;
}

export interface TerminalController {
  outputStore: TerminalOutputStore;
  /** True only for the currently selected execution path. */
  running: boolean;
  /** The command running in the selected path, for header labelling. */
  runningCommand: string;
  /** Commands running under any *other* execution path. */
  runningElsewhere: RunningTerminalCommand[];
  /**
   * Appends to `scope`'s buffer, defaulting to the selected one. Callers with
   * a long-running command pass the path it started in so its output cannot
   * land under whichever project the user has since switched to.
   * Complete captured records use a fresh snapshot parser; streamed appends
   * preserve their parser between chunks, including across Clear.
   */
  append: (text: string, scope?: string, options?: { complete?: boolean }) => void;
  /** Routes streamed runtime output by the process id that produced it. */
  appendProcess: (text: string, processId?: string) => void;
  /** Characters appended so far under `scope`, defaulting to the selected one. */
  appendedLength: (scope?: string) => number;
  /** Runs `command` in the selected execution path, or in `scope` when given. */
  run: (command: string, additionalWritableRoots?: string[], scope?: string, commandArgv?: string[], permission?: PermissionMode) => Promise<void>;
  stop: () => Promise<void>;
  /** Stops the process running in `scope`, which may not be the selected one. */
  stopIn: (scope: string) => Promise<void>;
  /** Whether `scope` has a live process, and which command it is. */
  runningIn: (scope: string) => { running: boolean; command: string };
  /** Origin printed by this exact live process, excluding earlier scrollback. */
  previewIn: (scope: string) => { processId: string; url: string; command: string } | null;
  /** The last `characters` of `scope`'s buffer, for callers that cannot watch the panel. */
  tail: (scope: string, characters: number) => string;
  /** Read-only retained terminal output; never creates or touches another session. */
  snapshot: (scope: string, maxCharacters?: number) => ProjectTerminalSnapshot;
  clear: () => void;
  write: (value: string) => void;
  resize: (columns: number, rows: number) => void;
  sizeRef: MutableRefObject<{ cols: number; rows: number }>;
}

interface TerminalSession {
  scope: string;
  running: boolean;
  runningCommand: string;
  processId: string | null;
  previewOrigin: string;
  previewLine: string;
  chunks: string[];
  snapshotChunks: string[];
  snapshotRetained: number;
  snapshotDiscarded: boolean;
  sanitizeSnapshot: (text: string) => string;
  retained: number;
  appended: number;
  generation: number;
  listeners: Set<() => void>;
  store: TerminalOutputStore;
  /** Ordering key for idle eviction. */
  touchedAt: number;
}

function createSession(scope: string, touchedAt: number): TerminalSession {
  const session: TerminalSession = {
    scope,
    running: false,
    runningCommand: "",
    processId: null,
    previewOrigin: "",
    previewLine: "",
    chunks: [],
    snapshotChunks: [],
    snapshotRetained: 0,
    snapshotDiscarded: false,
    sanitizeSnapshot: createTerminalSnapshotSanitizer(),
    retained: 0,
    appended: 0,
    generation: 0,
    listeners: new Set(),
    store: {
      appendedLength: () => session.appended,
      read: (cursor) => {
        let needed = session.appended - Math.max(cursor, session.appended - session.retained);
        if (needed <= 0) return { text: "", cursor: session.appended };
        // Walk back from the newest chunk so the work is proportional to the
        // delta, not to the retained buffer.
        const parts: string[] = [];
        for (let index = session.chunks.length - 1; index >= 0 && needed > 0; index -= 1) {
          const chunk = session.chunks[index];
          if (chunk.length <= needed) {
            parts.push(chunk);
            needed -= chunk.length;
          } else {
            parts.push(chunk.slice(chunk.length - needed));
            needed = 0;
          }
        }
        parts.reverse();
        return { text: parts.join(""), cursor: session.appended };
      },
      generation: () => session.generation,
      subscribe: (listener) => {
        session.listeners.add(listener);
        return () => session.listeners.delete(listener);
      },
    },
    touchedAt,
  };
  return session;
}

/**
 * The Tools terminal, scoped to one execution path at a time.
 *
 * Output, running state, and the PTY process all belong to the execution path
 * that produced them. A single shared buffer meant a command started in one
 * project kept streaming — and kept reporting "running" — under the next
 * project's Terminal header after a switch.
 */
export function useTerminal(options: {
  scrollback: number;
  permission: PermissionMode;
  /** Captured when a command launches. Zero disables its runtime deadline. */
  timeoutMinutes?: number;
  /** Execution path the Terminal panel is currently showing. */
  scope: string;
  onError: (message: string) => void;
}): TerminalController {
  const [, bumpRender] = useReducer((value: number) => value + 1, 0);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const sizeRef = useRef({ cols: 100, rows: 30 });
  const sessionsRef = useRef(new Map<string, TerminalSession>());
  const processScopesRef = useRef(new Map<string, { scope: string; sanitizeSnapshot: (text: string) => string }>());
  const clockRef = useRef(0);

  // Output lives outside React state: streamed command output can arrive many
  // times per frame, and routing it through setState re-rendered the entire
  // app per chunk. Consumers (xterm) subscribe and read the buffer directly.
  //
  // The buffer is a list of arriving chunks rather than one accumulated string.
  // Appending to a string and re-slicing it to the scrollback limit copied the
  // whole retained buffer twice per chunk — up to 500k characters each, which
  // dominated CPU and allocation for any command with substantial output. It
  // also silently broke display: once the accumulated string saturated the
  // limit its length stopped changing, so the delta the panel computed from
  // that length was always empty and no further output ever reached xterm.
  const sessionFor = useCallback((scope: string): TerminalSession => {
    const sessions = sessionsRef.current;
    const existing = sessions.get(scope);
    clockRef.current += 1;
    if (existing) {
      existing.touchedAt = clockRef.current;
      return existing;
    }
    const created = createSession(scope, clockRef.current);
    sessions.set(scope, created);
    // Drop the least recently shown idle sessions. A running one still owns a
    // live PTY and its output, so it is never discarded. Neither is the one
    // the panel is showing: background output for other projects must not
    // blank the scrollback the user is looking at.
    const shown = optionsRef.current.scope;
    const idle = [...sessions.values()]
      .filter((session) => !session.running && session.scope !== scope && session.scope !== shown)
      .sort((left, right) => left.touchedAt - right.touchedAt);
    for (let index = 0; idle.length - index > MAX_IDLE_SESSIONS; index += 1) {
      sessions.delete(idle[index].scope);
    }
    return created;
  }, []);

  const active = sessionFor(options.scope);

  const appendTo = useCallback((session: TerminalSession, text: string, sanitizeSnapshot = session.sanitizeSnapshot) => {
    if (!text) return "";
    // Small arrivals extend the newest chunk instead of adding an entry. A PTY
    // can emit a character at a time (progress spinners, raw-mode programs),
    // and one array entry per character made both the retained-window trim and
    // the per-string overhead scale with the character count rather than the
    // byte count.
    const chunks = session.chunks;
    const newest = chunks.length ? chunks[chunks.length - 1] : undefined;
    if (newest !== undefined && newest.length + text.length <= MAX_CHUNK_LENGTH) {
      chunks[chunks.length - 1] = `${newest}${text}`;
    } else {
      chunks.push(text);
    }
    session.retained += text.length;
    session.appended += text.length;
    const scrollback = optionsRef.current.scrollback;
    const limit = Number.isFinite(scrollback)
      ? Math.min(MAX_SCROLLBACK_CHARACTERS, Math.max(1, Math.trunc(scrollback)))
      : DEFAULT_SCROLLBACK_CHARACTERS;
    // Keep a separately bounded plain-text stream. Sanitizing only a raw tail
    // cannot recover an OSC/DCS opener already evicted from scrollback.
    const plain = sanitizeSnapshot(text);
    const snapshotChunks = session.snapshotChunks;
    const newestSnapshot = snapshotChunks.length ? snapshotChunks[snapshotChunks.length - 1] : undefined;
    if (plain && newestSnapshot !== undefined && newestSnapshot.length + plain.length <= MAX_CHUNK_LENGTH) snapshotChunks[snapshotChunks.length - 1] = `${newestSnapshot}${plain}`;
    else if (plain) snapshotChunks.push(plain);
    session.snapshotRetained += plain.length;
    while (session.snapshotRetained > limit) {
      session.snapshotDiscarded = true;
      const oldest = snapshotChunks[0];
      const excess = session.snapshotRetained - limit;
      if (oldest.length <= excess) { snapshotChunks.shift(); session.snapshotRetained -= oldest.length; }
      else {
        // Preserve a final high surrogate until its matching next chunk arrives.
        let start = excess;
        if (oldest.charCodeAt(start) >= 0xdc00 && oldest.charCodeAt(start) <= 0xdfff) start += 1;
        snapshotChunks[0] = oldest.slice(start);
        session.snapshotRetained -= start;
      }
    }
    while (session.retained > limit) {
      const oldest = session.chunks[0];
      const excess = session.retained - limit;
      if (oldest.length <= excess) {
        session.chunks.shift();
        session.retained -= oldest.length;
      } else {
        session.chunks[0] = oldest.slice(excess);
        session.retained = limit;
      }
    }
    for (const listener of session.listeners) listener();
    return plain;
  }, []);

  const append = useCallback((text: string, scope?: string, appendOptions?: { complete?: boolean }) => {
    appendTo(sessionFor(scope ?? optionsRef.current.scope), text, appendOptions?.complete ? terminalSnapshotText : undefined);
  }, [appendTo, sessionFor]);

  const appendProcess = useCallback((text: string, processId?: string) => {
    const route = processId ? processScopesRef.current.get(processId) : undefined;
    // Runtime streaming requires a client-owned process ID. Missing IDs and
    // events for unowned/retired processes must not enter the
    // selected project's buffer, which models can now read by project scope.
    if (route === undefined) return;
    const session = sessionFor(route.scope);
    const plain = appendTo(session, text, route.sanitizeSnapshot);
    if (session.processId !== processId || !plain) return;
    // Never accept a port split across chunks until its line is complete.
    // Keep only a small pending line and the normalized origin, no second log.
    const joined = session.previewLine + plain;
    const end = Math.max(joined.lastIndexOf("\r"), joined.lastIndexOf("\n"));
    session.previewLine = joined.slice(Math.max(end + 1, joined.length - 512));
    if (end >= 0 && joined.includes("://")) {
      session.previewOrigin = suggestedOrigin(joined.slice(0, end + 1)) || session.previewOrigin;
    }
  }, [appendTo, sessionFor]);

  const appendedLength = useCallback(
    (scope?: string) => sessionsRef.current.get(scope ?? optionsRef.current.scope)?.appended ?? 0,
    [],
  );

  const run = useCallback(async (command: string, additionalWritableRoots: string[] = [], scope?: string, commandArgv?: string[], permission?: PermissionMode) => {
    const launchOptions = optionsRef.current;
    const cwd = scope ?? launchOptions.scope;
    if (!cwd) return;
    const session = sessionFor(cwd);
    const trimmed = session.running ? "" : command.trim();
    if (!trimmed) return;
    const id = crypto.randomUUID();
    const sanitizeSnapshot = createTerminalSnapshotSanitizer();
    session.processId = id;
    session.previewOrigin = "";
    session.previewLine = "";
    session.running = true;
    session.runningCommand = trimmed;
    const processScopes = processScopesRef.current;
    processScopes.set(id, { scope: cwd, sanitizeSnapshot });
    // Retire the oldest completed routes first. A process that is still
    // running keeps its route however many commands start after it, otherwise
    // a long-lived dev server's output would drift into the selected project.
    for (const [routedId, route] of processScopes) {
      if (processScopes.size <= MAX_PROCESS_ROUTES) break;
      const owner = sessionsRef.current.get(route.scope);
      if (owner?.running && owner.processId === routedId) continue;
      processScopes.delete(routedId);
    }
    bumpRender();
    appendTo(session, `${session.appended ? "\n" : ""}$ ${trimmed}\n`, terminalSnapshotText);
    try {
      const result = await rpc<{ exitCode: number; stdout: string; stderr: string }>("command/exec", {
        command: commandArgv ?? shellCommand(trimmed),
        processId: id,
        tty: true,
        streamStdoutStderr: true,
        streamStdin: true,
        size: sizeRef.current,
        cwd,
        ...(sanitizeTerminalTimeoutMinutes(launchOptions.timeoutMinutes) === 0
          ? { disableTimeout: true }
          : { timeoutMs: sanitizeTerminalTimeoutMinutes(launchOptions.timeoutMinutes) * 60_000 }),
        sandboxPolicy: commandSandbox(permission ?? launchOptions.permission, cwd, additionalWritableRoots),
      });
      appendTo(session, `${result.stdout}${result.stderr}`, sanitizeSnapshot);
      appendTo(session, `\n[exit ${result.exitCode}]\n`, terminalSnapshotText);
    } catch (reason) {
      appendTo(session, `\n${friendlyError(reason)}\n`, terminalSnapshotText);
    } finally {
      session.running = false;
      session.runningCommand = "";
      session.processId = null;
      session.previewOrigin = "";
      session.previewLine = "";
      bumpRender();
    }
  }, [appendTo, sessionFor]);

  const stop = useCallback(async () => {
    const session = sessionsRef.current.get(optionsRef.current.scope);
    if (!session?.processId) return;
    try {
      await rpc("command/exec/terminate", { processId: session.processId });
    } catch (reason) {
      optionsRef.current.onError(friendlyError(reason));
    }
  }, []);

  /** Stop the command running in one scope, which may not be the visible one. */
  const stopIn = useCallback(async (scope: string) => {
    const session = sessionsRef.current.get(scope);
    if (!session?.processId) return;
    await rpc("command/exec/terminate", { processId: session.processId });
  }, []);

  const runningIn = useCallback((scope: string) => {
    const session = sessionsRef.current.get(scope);
    return { running: Boolean(session?.running), command: session?.runningCommand ?? "" };
  }, []);

  const previewIn = useCallback((scope: string) => {
    const session = sessionsRef.current.get(scope);
    if (!session?.running || !session.processId || !session.previewOrigin) return null;
    return { processId: session.processId, url: session.previewOrigin, command: session.runningCommand };
  }, []);

  const tail = useCallback((scope: string, characters: number) => {
    const session = sessionsRef.current.get(scope);
    if (!session) return "";
    return session.store.read(Math.max(0, session.appended - Math.max(0, characters))).text;
  }, []);

  const snapshot = useCallback((scope: string, maxCharacters?: number): ProjectTerminalSnapshot => {
    const session = sessionsRef.current.get(scope);
    const limit = terminalSnapshotLimit(maxCharacters);
    // Read only the requested tail. Joining all retained scrollback would
    // allocate up to 500k characters to return at most 20k on each tool read.
    let needed = limit;
    const parts: string[] = [];
    const chunks = session?.snapshotChunks ?? [];
    for (let index = chunks.length - 1; index >= 0 && needed > 0; index -= 1) {
      const chunk = chunks[index];
      parts.push(chunk.length <= needed ? chunk : chunk.slice(-needed));
      needed -= Math.min(needed, chunk.length);
    }
    const text = parts.reverse().join("");
    return {
      scope,
      available: Boolean(session),
      running: Boolean(session?.running),
      command: terminalSnapshotPrefix(terminalSnapshotText(session?.runningCommand ?? ""), 2_000),
      text: terminalSnapshotTail(text, limit),
      truncated: Boolean(session && (session.snapshotDiscarded || session.snapshotRetained > limit)),
      retainedCharacters: session?.snapshotRetained ?? 0,
      generation: session?.generation ?? 0,
      lifetime: "app-session",
    };
  }, []);

  const clear = useCallback(() => {
    const session = sessionFor(optionsRef.current.scope);
    if (!session.appended && !session.chunks.length) return;
    session.chunks = [];
    session.snapshotChunks = [];
    session.snapshotRetained = 0;
    session.snapshotDiscarded = false;
    session.previewOrigin = "";
    session.previewLine = "";
    session.retained = 0;
    session.appended = 0;
    session.generation += 1;
    for (const listener of session.listeners) listener();
    bumpRender();
  }, [sessionFor]);

  const write = useCallback((value: string) => {
    const session = sessionsRef.current.get(optionsRef.current.scope);
    if (!session?.processId || !session.running) return;
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    void rpc("command/exec/write", { processId: session.processId, deltaBase64: btoa(binary) })
      .catch((reason) => optionsRef.current.onError(friendlyError(reason)));
  }, []);

  const resize = useCallback((columns: number, rows: number) => {
    sizeRef.current = { cols: columns, rows };
    const session = sessionsRef.current.get(optionsRef.current.scope);
    if (!session?.processId || !session.running) return;
    void rpc("command/exec/resize", { processId: session.processId, size: { cols: columns, rows } }).catch(() => {});
  }, []);

  const runningElsewhere: RunningTerminalCommand[] = [];
  for (const session of sessionsRef.current.values()) {
    if (session.running && session.scope !== options.scope) {
      runningElsewhere.push({ scope: session.scope, command: session.runningCommand });
    }
  }

  return {
    outputStore: active.store,
    running: active.running,
    runningCommand: active.runningCommand,
    runningElsewhere,
    append,
    appendProcess,
    appendedLength,
    run,
    stop,
    stopIn,
    runningIn,
    previewIn,
    tail,
    snapshot,
    clear,
    write,
    resize,
    sizeRef,
  };
}
