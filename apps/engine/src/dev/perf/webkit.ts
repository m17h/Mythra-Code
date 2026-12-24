// The perf shell's window on a Mac. WKWebView has no debugging port, so the shell is built with the
// `qa-driver` feature (apps/desktop/src-tauri/src/mac/driver.rs) and takes requests as files in a folder:
// scripts for the page, and keys and wheel turns as events of the window's own. WebKit has no way to
// throttle the page or to read its heap, and says nothing about long animation frames.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { inTime, type View } from "./view.ts";

/** `[[days-]hours:]minutes:seconds.hundredths`, as `ps` says it, in ms. */
function cpuMs(text: string): number {
  const [clock = "", days = "0"] = text.trim().split("-").reverse();
  const parts = clock.split(":").map(Number);
  return 1000 * (Number(days) * 86_400 + parts.reduce((total, part) => total * 60 + part, 0));
}

export class WebKit implements View {
  readonly busyName = "page process CPU, 8 streaming (% of a core)";
  readonly exited: Promise<number | null>;
  readonly #child: ChildProcess;
  readonly #dir: string;
  #count = 0;

  private constructor(child: ChildProcess, dir: string) {
    this.#child = child;
    this.exited = new Promise((done) => child.once("exit", done));
    this.#dir = dir;
  }

  /** Starts the shell and connects once its page has loaded. */
  static async open(exe: string, home: string, dir: string): Promise<WebKit> {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const env = { ...process.env, MYTHRA_HOME: home, MYTHRA_QA_DIR: dir };
    const child = spawn(exe, [], { stdio: "ignore", env });
    const view = new WebKit(child, dir);
    try {
      // What's measured is the app, not what the user has in front of it.
      await inTime("the window's first answer", view.#ask("covered", ""));
      // Before the app's own page there's an empty one, which goes in the middle of an answer.
      while (
        !(await view
          .run("document.readyState === 'complete' && !!document.body?.firstElementChild")
          .catch(() => false))
      ) {
        await new Promise((r) => setTimeout(r, 100));
      }
      await view.run(readFileSync(new URL("./probe.js", import.meta.url), "utf8"));
      return view;
    } catch (err) {
      child.kill(); // ours, by its handle
      throw err;
    }
  }

  /** One request, answered in a file of its own. */
  async #ask(kind: string, text: string): Promise<string> {
    this.#count += 1;
    const file = (extension: string) => join(this.#dir, `${this.#count}.${extension}`);
    writeFileSync(file("tmp"), text);
    renameSync(file("tmp"), file(kind));
    while (!existsSync(file("out"))) {
      if (this.#child.exitCode !== null || this.#child.signalCode !== null) {
        throw new Error(`the shell exited (code ${this.#child.exitCode})`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    const answer = readFileSync(file("out"), "utf8");
    rmSync(file("out"));
    return answer;
  }

  async run<T = unknown>(expression: string): Promise<T> {
    // An expression, as DevTools takes it, whose last semicolon isn't part of it.
    const script = `const value = await (${expression.replace(/;\s*$/, "")}\n); return JSON.stringify({ value });`;
    const answer = await inTime(expression, this.#ask("js", script));
    if (!answer.startsWith("{")) throw new Error(`in the page: ${answer || "no answer"}`);
    return (JSON.parse(answer) as { value: T }).value;
  }

  async slow(rate: number): Promise<void> {
    if (rate !== 1) throw new Error("WebKit can't slow a page down: run it without --slow");
  }

  async type(text: string, gapMs: number): Promise<void> {
    await inTime("type", this.#ask("keys", `${gapMs} ${text}`));
  }

  async scroll(at: { x: number; y: number }, deltas: readonly number[], ms: number): Promise<void> {
    await inTime("scroll", this.#ask("wheel", [at.x, at.y, ms, ...deltas].join(" ")));
  }

  /** The page's own process, then the web view's others. */
  async #processes(): Promise<number[]> {
    const pids = (await inTime("the web view's processes", this.#ask("pids", ""))).split(" ");
    return pids.map(Number).filter((pid) => pid > 0);
  }

  async busy(): Promise<{ work: number; at: number }> {
    const [page] = await this.#processes();
    const time = execFileSync("/bin/ps", ["-o", "time=", "-p", String(page)], { encoding: "utf8" });
    return { work: cpuMs(time), at: performance.now() };
  }

  async heap(): Promise<null> {
    return null;
  }

  /** What Activity Monitor calls memory: the pages of each that are its own. */
  async processMemory(): Promise<number> {
    const pids = [this.#child.pid, ...(await this.#processes())];
    const args = ["--format", "bytes", ...pids.flatMap((pid) => ["-p", String(pid)])];
    const said = execFileSync("/usr/bin/footprint", args, { encoding: "utf8", maxBuffer: 2 ** 26 });
    const each = [...said.matchAll(/Footprint: (\d+) B/g)].map((m) => Number(m[1]));
    if (each.length < pids.length) throw new Error("footprint didn't find every process");
    return each.slice(0, pids.length).reduce((a, b) => a + b, 0);
  }

  crash(since: number): string {
    const dir = join(homedir(), "Library", "Logs", "DiagnosticReports");
    const reports = existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => /^(mythra-code-perf|com\.apple\.WebKit)/.test(f))
          .filter((f) => statSync(join(dir, f)).mtimeMs >= since)
      : [];
    return reports.length ? `macOS wrote ${reports.join(", ")}` : "macOS left no crash report";
  }

  async close(limitMs: number): Promise<void> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    const closed = this.run(`void __TAURI_INTERNALS__.invoke("shell_window_close")`).catch(
      () => {},
    );
    const limit = new Promise<"limit">((r) => setTimeout(() => r("limit"), limitMs).unref());
    const gone = this.exited.then(() => "gone" as const);
    if ((await Promise.race([gone, limit])) === "limit") {
      console.log("perf: the shell didn't close; killing it");
      this.#child.kill();
      await this.exited;
    }
    await closed;
  }
}
