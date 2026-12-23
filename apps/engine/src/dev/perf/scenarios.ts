// One perf run: what a user does with eight threads working at once and a very long conversation
// open, timed in the page (probe.js) and, for its CPU and memory, in the engine.
import { execFile } from "node:child_process";
import { cpus } from "node:os";
import type { EngineOp, EngineStats } from "./messages.ts";
import { BIG_TITLE, SMALL_TITLE } from "./seed.ts";
import type { Webview } from "./webview.ts";

export type Ask = <T = unknown>(op: EngineOp) => Promise<T>;
/**
 * A metric's name → its value this run. Lower is better, but for the ones that say what the run was
 * up against: this PC's load, its graphics card's clock, how much slower the page ran and how much
 * text streamed.
 */
export type Values = Record<string, number>;

/** docs/design/system/motion.md, "Performance budget" (the plan's own input budget is 100 ms). */
export const BUDGETS: readonly [metric: RegExp, atMost: number][] = [
  [/^start the app/, 500],
  [/^open .* thread/, 100],
  [/^keypress to paint p95/, 50],
  [/^scroll frame p95/, 1000 / 60],
  [/^scroll longest frame/, 50],
];

const TEXT = "please check the numbers on the second page and tell me what changed since then ";
const KEYS = 160;
const KEY_GAP_MS = 60;
const SCROLL_MS = 5_000;
const WHEEL_EVERY_MS = 16;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}

/** CPU time this PC has spent, busy and in all, over every core. */
function cpuTime(): { busy: number; all: number } {
  const t = { busy: 0, all: 0 };
  for (const { times } of cpus()) {
    const all = Object.values(times).reduce((a, b) => a + b, 0);
    t.all += all;
    t.busy += all - times.idle;
  }
  return t;
}

/**
 * The graphics card's clock in MHz, or null without an NVIDIA card. Drawing depends on it: an idle card
 * runs at about a tenth of its speed, and wakes when any program on the PC needs it.
 */
function gpuClock(): Promise<number | null> {
  const query = ["--query-gpu=clocks.gr", "--format=csv,noheader,nounits"];
  return new Promise((done) => {
    execFile("nvidia-smi", query, { windowsHide: true }, (err, out) => {
      const mhz = Number.parseInt(out, 10);
      done(err || Number.isNaN(mhz) ? null : mhz);
    });
  });
}

const seconds = (ms: number) => ms / 1000;
const MB = 1024 * 1024;

export class Run {
  readonly values: Values = {};
  /** Long animation frames per step, worst first: where to look when a number is bad. */
  readonly long: Record<string, unknown[]> = {};
  readonly #view: Webview;
  readonly #ask: Ask;
  readonly #threads: string[];
  readonly #slow: number;

  constructor(view: Webview, ask: Ask, threads: string[], slow: number) {
    this.#view = view;
    this.#ask = ask;
    this.#threads = threads;
    this.#slow = slow;
  }

  async all(): Promise<void> {
    const v = this.#view;
    const load = cpuTime();
    const start = await v.run<{ first: number; largest: number }>("__perf.started()");
    // The start is over before the page can be slowed.
    if (this.#slow === 1) {
      this.values["start the app: first paint (ms)"] = start.first;
      this.values["start the app: the last thread shows (ms)"] = start.largest;
    }
    const normal = await v.run<number>("__perf.work()");
    await v.send("Emulation.setCPUThrottlingRate", { rate: this.#slow });
    if (this.#slow > 1) {
      this.values["the page runs slower (times)"] = (await v.run<number>("__perf.work()")) / normal;
    }
    // Only the warm-up run starts elsewhere; the others start on this thread, the last one opened.
    if (!(await v.run(`__perf.current(${JSON.stringify(SMALL_TITLE)})`))) {
      await this.#open(SMALL_TITLE);
    }
    this.values["open the long thread, first time (ms)"] = await this.#open(BIG_TITLE);
    this.values["open a one-turn thread (ms)"] = await this.#open(SMALL_TITLE);

    await this.#ask({ op: "stream", threadIds: this.#threads });
    await sleep(1_000);
    this.values["open the long thread again, 8 streaming (ms)"] = await this.#open(BIG_TITLE);
    await this.#steady();
    await this.#type("last page");
    await this.#scroll("last page");
    await this.#memory("last page");

    await this.#unstick();
    await v.run("__perf.long()");
    this.values["load all 10,000 messages (s)"] = seconds(await v.run<number>("__perf.loadAll()"));
    await this.#note("load all");
    await v.run("__perf.jump()");
    await sleep(1_000);
    await this.#type("back at the end after all 10,000");
    await this.#scroll("back at the end after all 10,000");
    await this.#memory("back at the end after all 10,000");

    await this.#usage();
    await this.#memory("after leaving the thread");
    await this.#ask({ op: "stop", threadIds: this.#threads });
    // Where the next run's window opens.
    await this.#open(SMALL_TITLE);
    const now = cpuTime();
    this.values["CPU in use on this PC during the run (%)"] =
      (100 * (now.busy - load.busy)) / (now.all - load.all);
  }

  /** Opens a thread, and lets what it still loads finish before the next step. */
  async #open(title: string): Promise<number> {
    const ms = await this.#view.run<number>(`__perf.open(${JSON.stringify(title)})`);
    await sleep(1_000);
    return ms;
  }

  async #note(step: string): Promise<void> {
    const all = await this.#view.run<{ ms: number }[]>("__perf.long()");
    this.long[step] = all.sort((a, b) => b.ms - a.ms).slice(0, 8);
  }

  /** Eight streams and nobody typing: the engine's CPU and how busy the page's main thread is. */
  async #steady(): Promise<void> {
    const v = this.#view;
    const before = await this.#ask<EngineStats>({ op: "stats" });
    const page = await v.metrics();
    await sleep(10_000);
    const after = await this.#ask<EngineStats>({ op: "stats" });
    const now = await v.metrics();
    const wall = after.at - before.at;
    this.values["engine CPU, 8 streaming (% of a core)"] =
      (100 * (after.cpuMs - before.cpuMs)) / wall;
    this.values["page main thread busy, 8 streaming (%)"] =
      (100 * (now.TaskDuration - page.TaskDuration)) / (now.Timestamp - page.Timestamp);
    const flushes = after.flushes - before.flushes;
    if (flushes === 0) throw new Error("no text streamed: this would time an idle app");
    this.values["text flushes per second (load check)"] = flushes / seconds(wall);
    this.values["engine memory, 8 streaming (MB)"] = after.rss / MB;
  }

  async #type(where: string): Promise<void> {
    const v = this.#view;
    await v.run("__perf.startKeys()");
    await v.run("__perf.long()");
    for (let i = 0; i < KEYS; i++) {
      await v.key(TEXT[i % TEXT.length] as string);
      await sleep(KEY_GAP_MS);
    }
    const r = await v.run<{ main: number[]; slow: number[]; text: number }>("__perf.stopKeys()");
    if (r.main.length !== KEYS || r.text < KEYS) {
      throw new Error(`typed ${KEYS} keys, timed ${r.main.length}, the field holds ${r.text}`);
    }
    // Event Timing reports only events of 16 ms or more, in steps of 8; the rest count as 16.
    const events = [...r.slow, ...Array(Math.max(0, KEYS - r.slow.length)).fill(16)];
    this.values[`keypress to paint p95, ${where} (ms)`] = percentile(events, 95);
    this.values[`keypress to paint max, ${where} (ms)`] = Math.max(...events);
    this.values[`keypress on the main thread p95, ${where} (ms)`] = percentile(r.main, 95);
    await this.#note(`type, ${where}`);
    await v.run("__perf.clear()");
  }

  /** Wheels up and back down at about 9,000 px a second, while everything streams. */
  async #scroll(where: string): Promise<void> {
    const v = this.#view;
    const at = await v.run<{ x: number; y: number }>("__perf.center()");
    await v.run("__perf.long()");
    await v.run("__perf.startFrames()");
    const sent: Promise<void>[] = [];
    const clocks: Promise<number | null>[] = [];
    for (const deltaY of [-150, 150]) {
      clocks.push(gpuClock());
      const end = performance.now() + SCROLL_MS / 2;
      while (performance.now() < end) {
        sent.push(v.wheel(at, deltaY));
        await sleep(WHEEL_EVERY_MS);
      }
    }
    await Promise.all(sent);
    const { gaps, blank } = await v.run<{ gaps: number[]; blank: number }>("__perf.stopFrames()");
    const total = gaps.reduce((a, b) => a + b, 0);
    const late = gaps.filter((g) => g > 1000 / 60 + 1).reduce((a, b) => a + b, 0);
    this.values[`scroll frame p95, ${where} (ms)`] = percentile(gaps, 95);
    this.values[`scroll longest frame, ${where} (ms)`] = Math.max(...gaps);
    this.values[`scroll time in frames under 60 fps, ${where} (%)`] = (100 * late) / total;
    this.values[`scroll frames with a gap, ${where} (%)`] = (100 * blank) / (gaps.length + 1);
    const clock = (await Promise.all(clocks)).filter((mhz) => mhz !== null);
    if (clock.length) this.values[`graphics card clock, ${where} (MHz)`] = Math.min(...clock);
    await this.#note(`scroll, ${where}`);
    await v.run("__perf.jump()");
    await sleep(500);
  }

  async #unstick(): Promise<void> {
    const at = await this.#view.run<{ x: number; y: number }>("__perf.center()");
    await this.#view.wheel(at, -600);
    await sleep(300);
  }

  async #memory(where: string): Promise<void> {
    const { heap, nodes } = await this.#view.heap();
    const process = await this.#view.processMemory();
    this.values[`page JS heap, ${where} (MB)`] = heap / MB;
    this.values[`page DOM nodes, ${where}`] = nodes;
    this.values[`window memory, all processes, ${where} (MB)`] = process.total / MB;
  }

  /** The Usage page over 244,000 requests, and what its queries make everything else wait. */
  async #usage(): Promise<void> {
    const v = this.#view;
    await this.#ask({ op: "probe" });
    await v.run("__perf.long()");
    this.values["open Usage, 30 days (ms)"] = await v.run<number>("__perf.openUsage()");
    await sleep(500);
    this.values["Usage, all time by day (ms)"] = await v.run<number>(
      `__perf.usageRange("All time")`,
    );
    await sleep(500);
    await v.run(`__perf.usageRange("Last 30 days")`);
    const waits = await this.#ask<number[]>({ op: "probed" });
    this.values["longest wait for the engine's store on Usage (ms)"] = Math.max(...waits);
    const { rss } = await this.#ask<EngineStats>({ op: "stats" });
    this.values["engine memory, after Usage (MB)"] = rss / MB;
    await this.#note("usage");
  }
}
