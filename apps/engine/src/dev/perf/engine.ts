// The perf harness's engine process (started by perf.ts, never bundled): the composed engine with a
// fake provider in the Codex and Claude slots whose turns stream for minutes at a real provider's
// pace, each from its own child process. It talks to the harness over Node's IPC channel: seed the
// run folder, start and stop the eight streams, and report its own CPU time and memory.
//
//   MYTHRA_HOME=<run>/home MYTHRA_PERF_RUN=<run> MYTHRA_PERF_VERSION=<the shell's>
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createFakeAdapter,
  type FakeScript,
  type FakeStep,
  type ProviderAdapter,
} from "@mythra/provider-kit";
import { memoryBackend } from "@mythra/voice";
import { createFileLog, createShutdown, enginePaths, resolveHome } from "../../bootstrap/index.ts";
import { startComposedEngine } from "../../compose.ts";
import { createFeaturePorts } from "../../features/index.ts";
import { paragraph, reply, rng, toolPath } from "./content.ts";
import type { EngineOp, EngineReply, EngineStats } from "./messages.ts";
import { call, seed, threadOf, until } from "./seed.ts";

const run = process.env.MYTHRA_PERF_RUN;
if (!run || !process.env.MYTHRA_HOME || !process.send) {
  console.error("perf/engine.ts is started by `pnpm perf`.");
  process.exit(64);
}
const paths = enginePaths(resolveHome());
mkdirSync(paths.home, { recursive: true });
const log = createFileLog(paths.logDir);
const shutdown = createShutdown({ log, budgetMs: 15_000 });
shutdown.installSignalHandlers();
process.on("disconnect", () => void shutdown.shutdown("the perf harness ended"));

/** About 130 tokens a second, a fast model's pace. */
const PACE = { chunk: 16, everyMs: 25 };
const STREAM_REPLIES = 220;

/** Minutes of work: replies of every kind, with a read, an edit and a command between them. */
function streamSteps(seedNo: number): FakeStep[] {
  const r = rng(seedNo);
  const steps: FakeStep[] = [];
  for (let n = 0; n < STREAM_REPLIES; n++) {
    steps.push({ op: "text", text: paragraph(r, 2), channel: "reasoning", ...PACE });
    const read = toolPath(r);
    steps.push({
      op: "toolStart",
      id: `r${n}`,
      kind: "read",
      title: `Read ${read}`,
      paths: [read],
    });
    steps.push({ op: "toolEnd", id: `r${n}`, status: "done" });
    steps.push({ op: "text", text: reply(r, n), ...PACE });
    steps.push({ op: "toolStart", id: `c${n}`, kind: "command", title: "Test", cmd: "pnpm test" });
    for (let k = 0; k < 6; k++) {
      steps.push({ op: "toolOutput", id: `c${n}`, output: ` ✓ suite ${k + 1} (12 tests) 41ms\n` });
      steps.push({ op: "sleep", ms: 60 });
    }
    steps.push({ op: "toolEnd", id: `c${n}`, status: "done", exitCode: 0 });
    steps.push({ op: "usage", input: 900, output: 400 });
  }
  return steps;
}

function slot(brand: { displayName: string; logo: string }, model: string, label: string) {
  const base: FakeScript = {
    session: { billing: "subscription", model, authLabel: "Subscription" },
    turns: [{ steps: [{ op: "text", text: paragraph(rng(5), 6) }] }],
  };
  const streams = [1, 2, 3].map((n) => ({ steps: streamSteps(n) }));
  const make = (script: FakeScript) =>
    createFakeAdapter({ script, models: [{ id: model, label, default: true }], closeGraceMs: 300 });
  const quick = make(base);
  // A thread's first turn is short (the seed waits for it); the ones after stream.
  const streaming = make({ ...base, turns: [...base.turns, ...streams], resumeTurns: streams });
  const adapter: ProviderAdapter = {
    ...quick,
    ...brand,
    open: (o) => (o.mcpServers?.length ? streaming : quick).open(o),
    resume: (id, o) => streaming.resume(id, o),
  };
  return adapter;
}

const result = await startComposedEngine({
  paths,
  // The shell attaches to an engine of its own version, and replaces an older one.
  version: process.env.MYTHRA_PERF_VERSION ?? "0.0.0-perf",
  dev: true,
  secureDir: async (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  shutdown,
  log,
  spawnHelper: null,
  adapters: {
    codex: slot({ displayName: "Codex", logo: "codex" }, "gpt-6.3-astra", "GPT-6.3"),
    claude: slot({ displayName: "Claude Code", logo: "claude" }, "opus", "Opus 5.5"),
  },
  detectWaitMs: 5_000,
  timings: { idleMs: 24 * 60 * 60_000 },
  features: (ctx) =>
    createFeaturePorts({
      dataDir: paths.home,
      spawner: ctx.spawner,
      stopGraceMs: 300,
      voice: { backend: memoryBackend(), keyChanged: ctx.keyChanged },
      pricing: ctx.pricing,
      relay: { env: { home: join(run, "user-home"), platform: process.platform }, watch: false },
      // Its own empty folders: the harness never reads this computer's logs. Opening Usage also
      // looks at them again when the last look is a minute old, as it mostly is. A run gets there at
      // about a minute, some a little earlier; at 20 s, every run times the same thing.
      usageHistory: {
        accountsRoot: paths.accounts,
        roots: { claude: [join(run, "no-logs")], codex: [join(run, "no-logs")] },
        staleAfterMs: 20_000,
      },
    }),
});
if (result.kind === "locked") throw new Error("another engine holds the perf run folder");
const { engine } = result.composed;

const active = async (id: string) => (await threadOf(engine, id)).thread.activeTurnId !== null;
let waits: number[] = [];
let probing = false;

/** How long a one-row read waits for the DB worker: what every command and text flush waits too. */
async function probeStore(): Promise<void> {
  while (probing) {
    const at = performance.now();
    await engine.store.get("SELECT 1");
    waits.push(performance.now() - at);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function stats(): Promise<EngineStats> {
  const row = await engine.store.get<{ n: number }>(
    "SELECT count(*) AS n FROM changes WHERE op = 'text'",
  );
  const { user, system } = process.cpuUsage();
  const memory = process.memoryUsage();
  return {
    at: performance.now(),
    cpuMs: (user + system) / 1000,
    rss: memory.rss,
    heapUsed: memory.heapUsed,
    flushes: row?.n ?? 0,
  };
}

async function handle(op: EngineOp): Promise<unknown> {
  switch (op.op) {
    case "seed":
      return seed(engine, join(run as string, "projects"), paths.home);
    case "stream":
      for (const threadId of op.threadIds)
        await call(engine, "turn.send", {
          threadId,
          input: { text: "Carry on with the next part." },
        });
      return until(async () => {
        const on = await Promise.all(op.threadIds.map(async (id) => threadOf(engine, id)));
        return on.every((s) => s.turns.some((t) => t.status === "running"));
      });
    case "stop":
      for (const threadId of op.threadIds)
        if (await active(threadId)) await call(engine, "turn.stop", { threadId });
      return until(async () => {
        const on = await Promise.all(op.threadIds.map(active));
        return !on.includes(true);
      });
    case "stats":
      return stats();
    case "probe":
      waits = [];
      probing = true;
      void probeStore();
      return null;
    case "probed":
      probing = false;
      return waits;
    case "exit":
      setImmediate(() => void shutdown.shutdown("perf run done"));
      return null;
  }
}

const say = (m: EngineReply) => process.send?.(m);
process.on("message", (m: EngineOp & { id: number }) => {
  handle(m).then(
    (value) => say({ id: m.id, ok: true, value }),
    (err: Error) => say({ id: m.id, ok: false, error: err.stack ?? String(err) }),
  );
});
say({ id: 0, ok: true, value: "ready" });
