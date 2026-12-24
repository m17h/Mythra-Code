// `pnpm perf`: measures the real desktop window with eight threads streaming and a 10,000-message
// thread open (PLAN M7.6). Opt-in, never part of `pnpm check`. It drives WebView2 over its debugging
// port, and WebKit through the shell's test driver, on a Mac where someone is logged in. It builds
// the perf shell (apps/desktop/scripts/desktop.mjs), seeds a throwaway run folder through its own engine
// with the fake providers, then for each run starts a fresh engine and window, measures, and closes both.
// It prints each metric's median and range.
// One run before them isn't counted: it fills the profile's caches, as a first day's use would (the
// first time ever something is drawn, WebView2 compiles its shaders for up to 100 ms).
//
//   pnpm perf [--runs 5] [--slow 2] [--shell <exe>] [--json out.json] [--keep]
//
// `--slow 2` throttles the page's main thread at that DevTools rate, for a common laptop's sake (4
// is a stress test); the table says how many times slower the page then ran. `--shell` measures a
// shell built before instead of building one, to compare two.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EngineProcess } from "./child.ts";
import { BUDGETS, percentile, Run, type Values } from "./scenarios.ts";
import type { View } from "./view.ts";
import { WebKit } from "./webkit.ts";
import { Webview } from "./webview.ts";

const flag = (name: string) => process.argv.includes(name);
const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const RUNS = Number(option("--runs") ?? 5);
const SLOW = Number(option("--slow") ?? 1);
/** The whole harness stops itself if a step hangs; the build has its own limits. */
const LIMIT_MS = 3 * 60_000 + (RUNS + 1) * 5 * 60_000;
const CLOSE_MS = 20_000;
/** Runs that may end early and start again before the harness gives up. */
const LOST_RUNS = 3;
/**
 * How far a time may be over its budget by the clock alone. WebView2's ticks in tenths of a ms, so a frame at
 * exactly 60 fps can read 16.8. WebKit's ticks in whole ms and its frames come early and late: 95% of an idle
 * page's read 19 or less.
 */
const CLOCK_MS = process.platform === "darwin" ? 2.5 : 0.5;

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, "..", "..", "..", "..", "desktop");
const conf = JSON.parse(readFileSync(join(desktop, "src-tauri", "tauri.conf.json"), "utf8")) as {
  version: string;
};

const MAC = process.platform === "darwin";
if (!MAC && process.platform !== "win32") {
  console.error(
    "pnpm perf measures WebView2 and WebKit, so it runs on Windows and macOS (PLAN M7.6).",
  );
  process.exit(64);
}
if (MAC && SLOW !== 1) {
  console.error("WebKit can't slow a page down, so there's no --slow on a Mac.");
  process.exit(64);
}

/** Builds the shell and copies it to `to`: every checkout builds it at the same path. */
function buildShell(to: string): string {
  const r = spawnSync(process.execPath, [join(desktop, "scripts", "desktop.mjs"), "perf"], {
    cwd: desktop,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const line = r.stdout.split(/\r?\n/).findLast((l) => l.startsWith("perf shell: "));
  if (r.status !== 0 || !line) throw new Error(`the perf shell didn't build\n${r.stdout}`);
  const built = line.slice("perf shell: ".length).trim();
  if (!MAC) {
    copyFileSync(built, to);
    return to;
  }
  cpSync(built, to, { recursive: true, verbatimSymlinks: true });
  // macOS would list it as an app of the user's.
  rmSync(built, { recursive: true });
  return join(to, "Contents", "MacOS", "mythra-code-perf");
}

function devRoot(): string {
  if (MAC) return join(homedir(), "Library", "Caches", "mythra-dev", "perf");
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  return join(local, "mythra-dev", "perf");
}

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const folder = join(devRoot(), `run-${stamp}`);
const home = join(folder, "home");
const profile = join(folder, "webview");
mkdirSync(join(folder, "user-home"), { recursive: true });

let engine: EngineProcess | null = null;
let view: View | null = null;
let stopping = false;

async function closeBoth(): Promise<void> {
  await view?.close(CLOSE_MS).catch(() => {});
  await engine?.stop(CLOSE_MS).catch(() => {});
  view = null;
  engine = null;
}

async function cleanUp(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await closeBoth();
  if (flag("--keep")) console.log(`perf: kept ${folder}`);
  else rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  // Where the page's files are isn't the app's to say on a Mac.
  for (const place of MAC ? ["WebKit", "Caches", "HTTPStorages"] : []) {
    for (const name of ["mythra-code-perf", "com.mythra.code.perf"]) {
      const kept = join(homedir(), "Library", place, name);
      if (existsSync(kept)) rmSync(kept, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) {
  process.on(sig, () => void cleanUp().then(() => process.exit(130)));
}

const format = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1));

function verdict(value: number, budget: number | undefined): string {
  if (budget === undefined) return "";
  return `${value > budget + CLOCK_MS ? "OVER" : "ok, under"} ${format(budget)}`;
}

function table(runs: readonly Values[]): string {
  const names = Object.keys(runs[0] ?? {});
  const width = Math.max(...names.map((n) => n.length));
  const rows = names.map((name) => {
    const all = runs.map((r) => r[name] ?? Number.NaN);
    const median = percentile(all, 50);
    const range = `${format(Math.min(...all))}–${format(Math.max(...all))}`;
    const budget = BUDGETS.find(([metric]) => metric.test(name))?.[1];
    return `${name.padEnd(width)}  ${format(median).padStart(8)}   ${range.padEnd(16)} ${verdict(median, budget)}`;
  });
  const head = `${"".padEnd(width)}  ${"median".padStart(8)}   ${"range".padEnd(16)} budget`;
  return [head, ...rows.map((r) => r.trimEnd())].join("\n");
}

try {
  const exe =
    option("--shell") ?? buildShell(join(folder, `mythra-code-perf${MAC ? ".app" : ".exe"}`));
  // Temp files go with the run: playwright-core leaves a folder for each try before the window is up.
  const temp = join(folder, "temp");
  mkdirSync(temp);
  process.env.TEMP = process.env.TMP = temp;
  setTimeout(() => {
    console.error(`perf: stopped after ${LIMIT_MS / 60_000} minutes`);
    void cleanUp().then(() => process.exit(1));
  }, LIMIT_MS).unref();
  console.log("perf: seeding 8 threads, 10,000 messages and 244,000 usage requests");
  engine = new EngineProcess(home, folder, conf.version);
  await engine.ready;
  const threads = await engine.ask<string[]>({ op: "seed" });
  await engine.stop(CLOSE_MS);
  // Every run starts from the same store, not from what the run before it streamed.
  const db = join(home, "mythra.db");
  const seeded = join(folder, "seeded.db");
  copyFileSync(db, seeded);

  const measure = async (): Promise<Run> => {
    for (const file of [`${db}-wal`, `${db}-shm`]) rmSync(file, { force: true });
    copyFileSync(seeded, db);
    engine = new EngineProcess(home, folder, conf.version);
    await engine.ready;
    view = await (MAC ? WebKit.open(exe, home, profile) : Webview.open(exe, home, profile));
    const run = new Run(view, engine.ask, threads, SLOW);
    await run.all();
    return run;
  };

  const done: Run[] = [];
  let lost = 0;
  /** The run before went to its end, so this one opens warm and on the thread it left. */
  let warm = false;
  while (done.length < RUNS) {
    const started = Date.now();
    let failed: Error | null = null;
    try {
      const run = await measure();
      if (warm) done.push(run);
      console.log(warm ? `perf: run ${done.length} of ${RUNS} done` : "perf: warm-up run done");
      warm = true;
    } catch (err) {
      // An overlay hooked into WebView2 (RivaTuner's, for one) can crash the window mid-run.
      if (stopping || ++lost > LOST_RUNS) throw err;
      failed = err as Error;
      warm = false;
    }
    const lostView = view as View | null;
    await closeBoth();
    if (failed) {
      const why = failed.message.split("\n")[0];
      console.log(`perf: lost a run: ${why} (${lostView?.crash(started) ?? "no window"})`);
    }
  }
  const runs = done.map((r) => r.values);
  const long = done.map((r) => r.long);
  console.log(`\n${table(runs)}\n`);
  const slowed = SLOW > 1 ? `, the page's main thread throttled at DevTools rate ${SLOW}` : "";
  console.log(
    `${MAC ? "WebKit" : "WebView2"} in the Tauri shell, ${cpus()[0]?.model.trim()}, Node ${process.version}${slowed}.`,
  );
  const out = option("--json");
  if (out) writeFileSync(out, `${JSON.stringify({ runs, long }, null, 1)}\n`);
} catch (err) {
  console.error(`perf: ${(err as Error).stack ?? err}`);
  process.exitCode = 1;
} finally {
  await cleanUp();
}
process.exit();
