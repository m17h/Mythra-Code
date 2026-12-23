// A test entry point: the composed engine as its own process, like main.ts, but with the scripted
// fake provider in every provider's place, so the kill-and-reopen tests (M1.9) can terminate a real
// engine process without paid calls. The fake children start through mythra-spawn (MYTHRA_SPAWN),
// so they live in Job Objects exactly as real provider trees do.
//
//   MYTHRA_HOME=<home> MYTHRA_SPAWN=<helper> MYTHRA_FAKE_SCRIPTS=<json> node fake-engine.ts
//
// MYTHRA_FAKE_SCRIPTS is a FakeScript per provider id; MYTHRA_FAKE_GH names the script that plays
// `gh` (dev/fake-gh.ts). Every session open, send and answer is appended to
// `<home>/fake-calls.log`, so a test can prove nothing was resent after a restart, and the `/mcp`
// credential of every session to `<home>/fake-mcp.jsonl`, so a test can call it as the agent. Git,
// gh, the opens and the answers stop where the test armed a hold (holds.ts). With MYTHRA_FAKE_UPDATE
// it is the engine after an update, whose database has to be migrated first (next-db-worker.ts).
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { engine as core } from "@mythra/core";
import { leavesFolders } from "@mythra/core/testing";
import { createGh, createGit } from "@mythra/git";
import type { ProviderId } from "@mythra/protocol";
import {
  createFakeAdapter,
  type FakeScript,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderSession,
} from "@mythra/provider-kit";
import { memoryBackend } from "@mythra/voice";
import {
  createFileLog,
  createShutdown,
  EXIT_LOCKED,
  enginePaths,
  resolveHome,
} from "../bootstrap/index.ts";
import { startComposedEngine } from "../compose.ts";
import { createFeaturePorts } from "../features/index.ts";
import { createHolds } from "./holds.ts";

const paths = enginePaths(resolveHome());
mkdirSync(paths.home, { recursive: true });
const log = createFileLog(paths.logDir);
const calls = join(paths.home, "fake-calls.log");
const note = (what: string) =>
  appendFileSync(calls, `${process.pid} ${what.replaceAll("\n", " ")}\n`);
const holds = createHolds(paths.home);
const shutdown = createShutdown({ log, budgetMs: 5_000 });
shutdown.installSignalHandlers();

/** Logs opens, sends and answers; everything else passes through. */
function logged(id: ProviderId, adapter: ProviderAdapter): ProviderAdapter {
  const wrap = (s: ProviderSession): ProviderSession =>
    new Proxy(s, {
      get(target, prop) {
        if (prop === "send") {
          return (input: Parameters<ProviderSession["send"]>[0]) => {
            note(`send ${id} ${input.text}`);
            return target.send(input);
          };
        }
        if (prop === "respond") {
          return (...a: Parameters<ProviderSession["respond"]>) =>
            holds.step(`answer ${id}`, undefined, () => {
              note(`answer ${id}`);
              return target.respond(...a);
            });
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  const credential = (o: OpenOptions) => {
    const server = o.mcpServers?.[0];
    if (server) {
      const { url, headers } = server;
      const line = JSON.stringify({ provider: id, url, headers });
      appendFileSync(join(paths.home, "fake-mcp.jsonl"), `${line}\n`);
    }
  };
  return {
    ...adapter,
    detect: (ctx) => adapter.detect(ctx),
    models: (ctx) => adapter.models(ctx),
    capabilities: (m, a) => adapter.capabilities(m, a),
    open: (o) =>
      holds.step(`open ${id}`, o.cwd, async () => {
        note(`open ${id}`);
        credential(o);
        return wrap(await adapter.open(o));
      }),
    resume: async (sid, o) => {
      note(`resume ${id}`);
      return wrap(await adapter.resume(sid, o));
    },
  };
}

const scripts = JSON.parse(process.env.MYTHRA_FAKE_SCRIPTS ?? "{}") as Partial<
  Record<ProviderId, FakeScript>
>;
const adapters: Partial<Record<ProviderId, ProviderAdapter>> = {};
for (const [id, script] of Object.entries(scripts) as [ProviderId, FakeScript][]) {
  adapters[id] = logged(id, createFakeAdapter({ script, closeGraceMs: 300 }));
}
const helper = process.env.MYTHRA_SPAWN || null;
const fakeGh = process.env.MYTHRA_FAKE_GH;

const result = await startComposedEngine({
  paths,
  version: "9.9.9-test",
  dev: false,
  secureDir: async (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  shutdown,
  log,
  spawnHelper: helper,
  ...(process.env.MYTHRA_FAKE_UPDATE
    ? { storeWorkerUrl: new URL("./next-db-worker.ts", import.meta.url) }
    : {}),
  adapters,
  git: leavesFolders(core.createGitPort(holds.git(createGit()))),
  land: {
    git: holds.git(createGit()),
    ...(fakeGh ? { gh: holds.gh(createGh({ command: [process.execPath, fakeGh] })) } : {}),
  },
  detectWaitMs: 5_000,
  features: (ctx) =>
    createFeaturePorts({
      dataDir: paths.home,
      spawner: ctx.spawner,
      stopGraceMs: 300,
      voice: { backend: memoryBackend() },
      relay: { env: { home: paths.home, platform: process.platform }, watch: false },
      timeZone: "UTC",
    }),
});
if (result.kind === "locked") process.exit(EXIT_LOCKED);
