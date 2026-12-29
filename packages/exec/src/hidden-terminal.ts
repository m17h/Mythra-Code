// A program run in a terminal nobody sees, for what it only shows on its screen (Cursor's `/usage`,
// U7). Whoever opens one reads the screen as text, types, and closes it; the program and what it
// started end with it.
import {
  guardPty,
  killWithoutHelper,
  loadNodePty,
  type PtyLoader,
  releaseAfterExit,
} from "./node-pty.ts";
import { Screen } from "./screen.ts";
import type { Env } from "./spawner.ts";

/** How long `close` waits for the program to be gone. */
const CLOSE_MS = 5_000;

export interface HiddenTerminalOptions {
  file: string;
  args: readonly string[];
  cwd: string;
  env: Env;
  cols: number;
  rows: number;
}

export interface HiddenTerminal {
  /** What the screen shows now, line by line. */
  lines(): string[];
  type(text: string): void;
  /** Resolves true once `test` holds for the screen; false if the program ended or `signal` did first. */
  until(test: (lines: string[]) => boolean, signal: AbortSignal): Promise<boolean>;
  /** Ends the program and what it started. */
  close(): Promise<void>;
}

export class HiddenTerminals {
  readonly #load: PtyLoader;
  readonly #log: (message: string, err: unknown) => void;
  readonly #open = new Set<HiddenTerminal>();
  #disposed = false;

  constructor(o: { loadPty?: PtyLoader; log?: (message: string, err: unknown) => void } = {}) {
    this.#load = o.loadPty ?? loadNodePty;
    this.#log = o.log ?? (() => {});
  }

  async open(o: HiddenTerminalOptions): Promise<HiddenTerminal> {
    const pty = await this.#load();
    // Shutdown can begin while the module loads. quirk: PLATFORM-020
    if (this.#disposed) throw new Error("Terminals are shutting down; nothing new opens");
    const { file, args, cwd, cols, rows } = o;
    const env = { ...o.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
    const proc = pty.spawn(file, [...args], { name: "xterm-256color", cols, rows, cwd, env });
    guardPty(proc, (err) => this.#log("a pipe of a hidden terminal broke", err));
    killWithoutHelper(proc);
    const screen = new Screen(cols, rows);
    const looks = new Set<() => void>();
    let over = false;
    let closing = false;
    let closed: Promise<void> | null = null;
    proc.onData((data) => {
      screen.write(data);
      for (const look of [...looks]) look();
    });
    const exited = new Promise<void>((resolve) => {
      proc.onExit(() => {
        over = true;
        releaseAfterExit(proc);
        for (const look of [...looks]) look();
        resolve();
      });
    });
    const terminal: HiddenTerminal = {
      lines: () => screen.lines(),
      type(text) {
        if (!over && !closing) proc.write(text);
      },
      until: (test, signal) =>
        new Promise((resolve) => {
          const look = () => {
            const holds = !signal.aborted && test(screen.lines());
            if (!holds && !over && !closing && !signal.aborted) return;
            looks.delete(look);
            signal.removeEventListener("abort", look);
            resolve(holds);
          };
          looks.add(look);
          signal.addEventListener("abort", look);
          look();
        }),
      close: () => {
        closing = true;
        closed ??= (async () => {
          for (const look of [...looks]) look();
          if (!over) {
            try {
              proc.kill();
            } catch {
              // Already gone.
            }
            let timer: NodeJS.Timeout | undefined;
            const late = new Promise<void>((resolve) => {
              timer = setTimeout(resolve, CLOSE_MS);
              timer.unref();
            });
            await Promise.race([exited, late]);
            clearTimeout(timer);
          }
          this.#open.delete(terminal);
        })();
        return closed;
      },
    };
    this.#open.add(terminal);
    return terminal;
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    await Promise.all([...this.#open].map((t) => t.close()));
  }
}
