// Opt-in live smoke of the composed engine with the real providers. Paid (on subscriptions, plan
// quota): about twenty tiny Haiku and gpt-6-luna turns. Never part of `pnpm check`.
//
//   pnpm live:smoke --paid [step ...]        (or MYTHRA_LIVE=1; MYTHRA_LIVE_KEEP=1 keeps the home)
//
// Starts `node src/main.ts` on a temporary MYTHRA_HOME (never ~/.mythra/code), with mythra-spawn
// from the shared Cargo target when a current build is there, and drives it with the real
// @mythra/client: plain turns, approvals, Stop, steer and queue, Run, a Claude parent delegating to
// a Codex child, Haiku asked for a sub-agent, a new thread and another thread's
// answer in plain words, and M1.9's kill-and-reopen mid-turn, mid-approval and mid-Run. Each step reports
// pass or fail; the engine and every folder it made are removed at the end. The engine is only
// ever killed by the PID this script spawned.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectClient,
  type EngineProcess,
  findSpawnHelper,
  MAIN,
  startEngineProcess,
  until,
} from "../testing/engine-process.ts";
import { acrossThreads } from "./across-step.ts";
import { askForSubagent, delegateToCodex } from "./delegate-step.ts";
import { makeRepo, state, waitReady } from "./drive.ts";
import { killMidApproval, killMidRun, killMidTurn } from "./kill-steps.ts";
import {
  type Ctx,
  claudeApproval,
  claudePlain,
  claudeStop,
  codexApproval,
  codexPlain,
  codexStop,
  runSession,
  steerAndQueue,
} from "./steps.ts";

const STEPS: Record<string, (x: Ctx) => Promise<void>> = {
  claudePlain,
  codexPlain,
  claudeApproval,
  codexApproval,
  claudeStop,
  codexStop,
  steerAndQueue,
  runSession,
  delegateToCodex,
  askForSubagent,
  acrossThreads,
  killMidTurn,
  killMidApproval,
  killMidRun,
};

const args = process.argv.slice(2);
if (process.env.MYTHRA_LIVE !== "1" && !args.includes("--paid")) {
  console.error(
    "The live smoke runs paid provider turns; pass --paid (or MYTHRA_LIVE=1) to confirm.",
  );
  process.exit(2);
}
const named = args.filter((a) => a !== "--paid");
const wanted = named.length ? named : Object.keys(STEPS);
for (const w of wanted)
  if (!STEPS[w]) throw new Error(`unknown step ${w}; steps: ${Object.keys(STEPS).join(", ")}`);

const root = mkdtempSync(join(tmpdir(), "mythra-live-"));
const home = join(root, "home");
const found = findSpawnHelper();
const helper = "bin" in found ? found.bin : null;
const why = "skip" in found ? found.skip : "";
console.log(`home ${home}\nmythra-spawn ${helper ?? `none, so no Job Objects (${why})`}`);
const start = () =>
  startEngineProcess({ main: MAIN, home, env: helper ? { MYTHRA_SPAWN: helper } : {} });
const projectDir = makeRepo(join(root, "project"));
const results: { step: string; ok: boolean; ms: number; error?: string }[] = [];
let engine: EngineProcess | null = null;

const x: Ctx = {
  get engine() {
    return engine as EngineProcess;
  },
  c: null as unknown as Ctx["c"],
  projectId: "",
  log: (m) => console.log(`  ${m.replace(/\n/g, "\n  ")}`),
  restart: async () => {
    engine = await start();
    await connected(x);
  },
};

async function connected(ctx: Ctx): Promise<void> {
  await waitReady(ctx.c);
  ctx.c.subscribe("providers");
  await until(
    () =>
      ["claude", "codex"].every((p) => state(ctx.c).entities.provider.get(p)?.status === "ready"),
    60_000,
    "both providers to be ready",
  );
}

try {
  const t0 = Date.now();
  engine = await start();
  console.log(`engine pid ${engine.pid} ready in ${Date.now() - t0} ms`);
  x.c = connectClient(home, (m) => console.warn(`  [client] ${m}`));
  await connected(x);
  x.projectId = (
    (await x.c.call("project.add", { path: projectDir })).result as { projectId: string }
  ).projectId;
  await x.c.call("project.trust", { projectId: x.projectId, trusted: true });
  x.c.subscribe("project", { projectId: x.projectId });
  for (const step of wanted) {
    const s0 = Date.now();
    console.log(`▶ ${step}`);
    try {
      await (STEPS[step] as (x: Ctx) => Promise<void>)(x);
      results.push({ step, ok: true, ms: Date.now() - s0 });
      console.log(`✔ ${step} (${Date.now() - s0} ms)`);
    } catch (e) {
      results.push({ step, ok: false, ms: Date.now() - s0, error: (e as Error).message });
      console.log(`✘ ${step}: ${(e as Error).message}`);
    }
  }
} finally {
  x.c?.close();
  if (engine) console.log(`engine stopped: ${await engine.stop(40_000)}`);
  console.log("\nresults:");
  for (const r of results)
    console.log(`  ${r.ok ? "PASS" : "FAIL"} ${r.step} ${r.ms} ms${r.error ? `: ${r.error}` : ""}`);
  if (process.env.MYTHRA_LIVE_KEEP === "1") console.log(`kept ${root}`);
  else rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}
