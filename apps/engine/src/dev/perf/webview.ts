// The window the perf harness measures: the real desktop shell (Tauri on WebView2) showing the built
// UI, under its own identity (com.mythra.code.perf), attached to the harness's engine through
// MYTHRA_HOME and driven over WebView2's debugging port. The installed app, its data and its
// profile are never touched: the shell's profile is a folder of the run.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The few parts of playwright-core the harness uses (it isn't a dependency of the repo). */
interface Cdp {
  send<T = unknown>(method: string, params?: object): Promise<T>;
}
interface Browser {
  contexts(): { pages(): { url(): string }[]; newCDPSession(page: object): Promise<Cdp> }[];
  newBrowserCDPSession(): Promise<Cdp>;
  close(): Promise<void>;
}

/** playwright-core from this PC's screenshot tool, or MYTHRA_PLAYWRIGHT. */
async function playwright(): Promise<{ connectOverCDP(url: string): Promise<Browser> }> {
  const dir =
    process.env.MYTHRA_PLAYWRIGHT ??
    join(homedir(), ".claude", "tools", "screenshot", "node_modules", "playwright-core");
  const entry = join(dir, "index.mjs");
  if (!existsSync(entry)) {
    throw new Error(`playwright-core isn't in ${dir}; set MYTHRA_PLAYWRIGHT to its folder`);
  }
  return ((await import(pathToFileURL(entry).href)) as { chromium: never }).chromium;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/**
 * Wry's own disabled features (an extra list replaces it), and the ones that would slow or stop
 * painting while another window covers this one: what's measured is the app, not the desktop.
 */
const BROWSER_ARGS = [
  "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
];

/** The longest any one step in the page may take. */
const STEP_MS = 120_000;

export interface Metrics {
  TaskDuration: number;
  ScriptDuration: number;
  LayoutDuration: number;
  RecalcStyleDuration: number;
  Timestamp: number;
}

export class Webview {
  readonly exited: Promise<number | null>;
  readonly #child: ChildProcess;
  readonly #browser: Browser;
  readonly #root: Cdp;
  readonly #page: Cdp;

  private constructor(child: ChildProcess, browser: Browser, root: Cdp, page: Cdp) {
    this.#child = child;
    this.exited = new Promise((done) => child.once("exit", done));
    this.#browser = browser;
    this.#root = root;
    this.#page = page;
  }

  /** Starts the shell and connects once its page has loaded. */
  static async open(exe: string, home: string, profile: string): Promise<Webview> {
    const chromium = await playwright();
    const port = await freePort();
    const child = spawn(exe, [], {
      stdio: "ignore",
      env: {
        ...process.env,
        MYTHRA_HOME: home,
        WEBVIEW2_USER_DATA_FOLDER: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
          ...BROWSER_ARGS,
          `--remote-debugging-port=${port}`,
        ].join(" "),
      },
    });
    const deadline = performance.now() + 60_000;
    try {
      for (;;) {
        if (performance.now() > deadline) throw new Error("the window never answered");
        if (child.exitCode !== null) throw new Error(`the shell exited (code ${child.exitCode})`);
        const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
        const context = browser?.contexts()[0];
        const page = context?.pages().find((p) => p.url().startsWith("http"));
        if (browser && context && page) {
          const cdp = await context.newCDPSession(page);
          await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
          await cdp.send("Performance.enable");
          const view = new Webview(child, browser, await browser.newBrowserCDPSession(), cdp);
          await view.run(readFileSync(new URL("./probe.js", import.meta.url), "utf8"));
          return view;
        }
        await browser?.close();
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch (err) {
      child.kill(); // ours, by its handle
      throw err;
    }
  }

  /** Evaluates an expression in the page and returns its (awaited) value; a stuck one is named. */
  async run<T = unknown>(expression: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const stuck = new Promise<never>((_, fail) => {
      const why = `stuck for ${STEP_MS / 1000} s in the page: ${expression.slice(0, 80)}`;
      timer = setTimeout(() => fail(new Error(why)), STEP_MS);
    });
    const asked = this.#page.send<{
      result: { value: T };
      exceptionDetails?: { exception?: { description?: string }; text: string };
    }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    const r = await Promise.race([asked, stuck]).finally(() => clearTimeout(timer));
    const failed = r.exceptionDetails;
    if (failed) throw new Error(`in the page: ${failed.exception?.description ?? failed.text}`);
    return r.result.value;
  }

  send<T = unknown>(method: string, params?: object): Promise<T> {
    return this.#page.send<T>(method, params);
  }

  async key(ch: string): Promise<void> {
    const code = ch === " " ? "Space" : `Key${ch.toUpperCase()}`;
    const windowsVirtualKeyCode = ch.toUpperCase().charCodeAt(0);
    const key = { key: ch, code, windowsVirtualKeyCode };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, ...key });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }

  async wheel(at: { x: number; y: number }, deltaY: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY });
  }

  async metrics(): Promise<Metrics> {
    const { metrics } = await this.send<{ metrics: { name: string; value: number }[] }>(
      "Performance.getMetrics",
    );
    return Object.fromEntries(metrics.map((m) => [m.name, m.value])) as unknown as Metrics;
  }

  /** The page's own memory once garbage is collected: JS heap in bytes, and DOM nodes. */
  async heap(): Promise<{ heap: number; nodes: number }> {
    await this.send("HeapProfiler.enable");
    for (let i = 0; i < 3; i++) await this.send("HeapProfiler.collectGarbage");
    const { usedSize } = await this.send<{ usedSize: number }>("Runtime.getHeapUsage");
    const { nodes } = await this.send<{ nodes: number }>("Memory.getDOMCounters");
    return { heap: usedSize, nodes };
  }

  /** Private memory of the shell and every WebView2 process it runs, in bytes. */
  async processMemory(): Promise<{ total: number; page: number }> {
    const { processInfo } = await this.#root.send<{
      processInfo: { id: number; type: string }[];
    }>("SystemInfo.getProcessInfo");
    const page = processInfo.filter((p) => p.type === "renderer").map((p) => p.id);
    const all = [...processInfo.map((p) => p.id), this.#child.pid];
    // A helper process that ended since then only leaves its own line out.
    const script = `Get-Process -Id ${all.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.PrivateMemorySize64)" }; exit 0`;
    const out = execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
    });
    const bytes = new Map(
      out
        .trim()
        .split(/\r?\n/)
        .map((l) => l.split(" ").map(Number)) as never,
    );
    const sum = (ids: (number | undefined)[]) =>
      ids.reduce<number>((n, id) => n + (Number(bytes.get(id as never)) || 0), 0);
    return { total: sum(all), page: sum(page) };
  }

  async screenshot(): Promise<Buffer> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot");
    return Buffer.from(data, "base64");
  }

  /** Closes the window as the user would, which also asks the engine to stop. */
  async close(limitMs: number): Promise<void> {
    await this.run(`void __TAURI_INTERNALS__.invoke("shell_window_close")`).catch(() => {});
    await this.#browser.close().catch(() => {});
    const limit = new Promise<"limit">((r) => setTimeout(() => r("limit"), limitMs).unref());
    if ((await Promise.race([this.exited, limit])) === "limit") {
      console.log("perf: the shell didn't close; killing it");
      this.#child.kill();
      await this.exited;
    }
  }
}
