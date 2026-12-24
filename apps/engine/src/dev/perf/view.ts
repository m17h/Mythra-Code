// The desktop window as the perf harness uses it. WebView2 is driven over its debugging port
// (webview.ts), WebKit through the shell's own test driver (webkit.ts), and what one of them can't measure
// is left out of its table.

/** The longest any one step in the page may take. */
const STEP_MS = 120_000;

export interface View {
  /** What `busy` counts. */
  readonly busyName: string;
  /** Evaluates an expression in the page and returns its (awaited) value. */
  run<T = unknown>(expression: string): Promise<T>;
  /** Makes the page's main thread run this many times slower, where that's possible. */
  slow(rate: number): Promise<void>;
  /** Types into what has the focus, one key every `gapMs`. */
  type(text: string, gapMs: number): Promise<void>;
  /** Turns the wheel over a point of the page: by each delta, every 16 ms, for `ms`. */
  scroll(at: { x: number; y: number }, deltas: readonly number[], ms: number): Promise<void>;
  /** How long the page has worked until now, on a clock, both in ms. */
  busy(): Promise<{ work: number; at: number }>;
  /** The page's own memory once garbage is collected: JS heap in bytes, and DOM nodes. */
  heap(): Promise<{ heap: number; nodes: number } | null>;
  /** Memory of the shell and every process of the web view, in bytes. */
  processMemory(): Promise<number>;
  /** Why a window that's gone went, as far as it left a report since `since` (ms). */
  crash(since: number): string;
  /** Closes the window as the user would, which also asks the engine to stop. */
  close(limitMs: number): Promise<void>;
}

/** `work`, or an error that names the step it hung in. */
export async function inTime<T>(expression: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const stuck = new Promise<never>((_, fail) => {
    const why = `stuck for ${STEP_MS / 1000} s in the page: ${expression.slice(0, 80)}`;
    timer = setTimeout(() => fail(new Error(why)), STEP_MS);
  });
  return Promise.race([work, stuck]).finally(() => clearTimeout(timer));
}
