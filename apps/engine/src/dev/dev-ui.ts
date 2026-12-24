// `pnpm dev:ui`: the one supported way to run the web UI against a fake engine. It makes a throwaway
// run folder under the dev root (two Git sample projects and an engine home), starts ui-engine.ts
// (the composed engine, fake provider in both slots, seeded), then Vite pointed at that engine, and
// prints the URL. Ctrl+C stops Vite and closes the engine's stdin, so the engine shuts itself down
// with its own provider processes; only a child that ignores that is killed, by the handle we
// spawned it with. The run folder is deleted on the way out unless `--keep` is given.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const KEEP = process.argv.includes("--keep");
// `--real-usage`: the Usage page's history reads this computer's own Claude Code and Codex logs
// (read-only, decisions/0012) instead of none, for screenshots with real numbers.
if (process.argv.includes("--real-usage")) process.env.MYTHRA_DEV_REAL_USAGE = "1";
// `--stale-limits`: each sign-in answers only its first plan-limits read, so the Usage page shows
// kept figures getting older ("as of 2 min ago"), and a window resets while it's open (M3.37).
if (process.argv.includes("--stale-limits")) process.env.MYTHRA_DEV_LIMITS = "stale";
// `--all-providers`: Cursor and OpenRouter are set up too, so every provider's logo and models show.
if (process.argv.includes("--all-providers")) process.env.MYTHRA_DEV_ALL_PROVIDERS = "1";
// `--first-run`: no sample projects or threads, so the app opens on the first-run setup.
if (process.argv.includes("--first-run")) process.env.MYTHRA_DEV_FIRST_RUN = "1";
// `--returning`: the first-run setup as someone who used Mythra before gets it: over the sample
// projects (an older 2.0), or with `--first-run` over nothing (1.x).
if (process.argv.includes("--returning")) process.env.MYTHRA_DEV_RETURNING = "1";
// `--no-agents`: with `--first-run`, no agent is ready until `<run>/agents-ready` exists.
if (process.argv.includes("--no-agents")) process.env.MYTHRA_DEV_NO_AGENTS = "1";
// `--old-claude`: Claude Code is a version too old to list the newest models, which the picker adds.
if (process.argv.includes("--old-claude")) process.env.MYTHRA_DEV_OLD_CLAUDE = "1";
// `--long`: only a long conversation, whose next answers stream (seed-long.ts), and a short one.
if (process.argv.includes("--long")) process.env.MYTHRA_DEV_LONG = "1";
// `--agents`: only threads whose agents have sub-agents at work: 2, 5 and 12 of them, 3 with
// 3 more waiting for a slot, and one that starts and finishes some when you send it a message (seed-agents.ts).
if (process.argv.includes("--agents")) process.env.MYTHRA_DEV_AGENTS = "1";
// `--slow-agents`: Claude Code and Codex take 3 s to start, as the real ones can, and each start is printed.
if (process.argv.includes("--slow-agents")) process.env.MYTHRA_DEV_SLOW_AGENTS = "1";
// `--port 5180`: Vite's port (5173 by default), for a second harness beside one already running.
const portAt = process.argv.indexOf("--port");
const PORT = Number(portAt > 0 ? process.argv[portAt + 1] : process.env.MYTHRA_DEV_UI_PORT) || 5173;
// The engine (its allowed origin) and Vite's config (its port and ticket check) both read it.
process.env.MYTHRA_DEV_UI_PORT = String(PORT);
const STOP_LIMIT_MS = 15_000;
const SEED_LIMIT_MS = 120_000;
const here = dirname(fileURLToPath(import.meta.url));
const webDir = join(here, "..", "..", "..", "web");

/** `%LOCALAPPDATA%\mythra-dev\dev-ui` on Windows, a cache folder elsewhere. */
function devRoot(): string {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return join(local, "mythra-dev", "dev-ui");
  }
  const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cache, "mythra-dev", "dev-ui");
}

/** Earlier runs whose engine is gone are deleted; a run whose engine still answers is left alone. */
function removeStaleRuns(root: string): void {
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    try {
      const info = JSON.parse(readFileSync(join(dir, "home", "engine.json"), "utf8"));
      process.kill(info.pid, 0);
      console.log(`dev-ui: leaving ${dir} (its engine, pid ${info.pid}, is still running)`);
      continue;
    } catch {
      // No engine.json, or its process is gone.
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

const root = devRoot();
removeStaleRuns(root);
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const run = join(root, `run-${stamp}`);
const home = join(run, "home");
mkdirSync(home, { recursive: true });
mkdirSync(join(run, "user-home"), { recursive: true });

const engine: ChildProcess = spawn(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", join(here, "ui-engine.ts")],
  {
    env: { ...process.env, MYTHRA_HOME: home, MYTHRA_DEV_UI_RUN: run },
    stdio: ["pipe", "pipe", "inherit"],
  },
);
let vite: { close(): Promise<void> } | null = null;
let stopping = false;

const exited = new Promise<number | null>((done) => engine.once("exit", (code) => done(code)));

async function stop(code: number): Promise<never> {
  if (stopping) return new Promise<never>(() => {});
  stopping = true;
  console.log("dev-ui: stopping");
  await vite?.close().catch(() => {});
  engine.stdin?.end();
  const limit = new Promise<"limit">((r) => setTimeout(() => r("limit"), STOP_LIMIT_MS).unref());
  if ((await Promise.race([exited, limit])) === "limit" && engine.exitCode === null) {
    console.log(`dev-ui: the engine didn't stop within ${STOP_LIMIT_MS / 1000}s; killing it`);
    engine.kill();
    await exited;
  }
  if (KEEP) console.log(`dev-ui: kept ${run}`);
  else rmSync(run, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(code);
}

for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
  process.on(sig, () => void stop(0));
}
void exited.then((code) => {
  if (!stopping) {
    console.error(`dev-ui: the engine exited on its own (code ${code}); log in ${home}`);
    void stop(1);
  }
});

const ready = new Promise<void>((resolve, reject) => {
  // From the last line: the scenes keep growing, and this is for a seed that's stuck, not a long one.
  const stuck = `seeding got stuck: nothing new for ${SEED_LIMIT_MS / 1000}s`;
  const timer = setTimeout(() => reject(new Error(stuck)), SEED_LIMIT_MS);
  createInterface({ input: engine.stdout as NodeJS.ReadableStream }).on("line", (line) => {
    if (line.startsWith("MYTHRA_DEV_UI_READY")) {
      clearTimeout(timer);
      resolve();
    } else if (line.startsWith("MYTHRA_DEV_UI_FAILED")) {
      clearTimeout(timer);
      reject(new Error(line.slice("MYTHRA_DEV_UI_FAILED ".length)));
    } else {
      timer.refresh();
      console.log(`engine: ${line}`);
    }
  });
});

try {
  await ready;
  // Vite runs in this process, so stopping it is a call, not a kill. Its config reads the engine's
  // engine.json from MYTHRA_HOME when the page asks for a ticket.
  process.env.MYTHRA_HOME = home;
  const viteEntry = join(
    dirname(createRequire(join(webDir, "package.json")).resolve("vite/package.json")),
    "dist",
    "node",
    "index.js",
  );
  const { createServer } = (await import(pathToFileURL(viteEntry).href)) as {
    createServer(o: object): Promise<{ listen(): Promise<unknown>; close(): Promise<void> }>;
  };
  const server = await createServer({ root: webDir, configFile: join(webDir, "vite.config.ts") });
  vite = server;
  await server.listen();
  console.log("");
  console.log(`  Mythra UI on the fake engine:  http://localhost:${PORT}/`);
  console.log(`  Data (${KEEP ? "kept" : "deleted"} on exit):  ${run}`);
  console.log("  Ctrl+C stops Vite and the engine.");
  console.log("");
} catch (err) {
  const message = (err as Error).message ?? String(err);
  console.error(`dev-ui: ${message}`);
  if (/EADDRINUSE|in use/i.test(message)) {
    console.error(
      `dev-ui: port ${PORT} is taken (another Vite or dev:ui?). Pick another: pnpm dev:ui --port 5180`,
    );
  }
  await stop(1);
}
