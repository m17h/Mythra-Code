// The contract suite's scenarios as fake scripts, plus a ready-made harness. Engine tests reuse
// these when they need "a provider that asks for approval" without writing a script.

import type { OpenOptions } from "../adapter.ts";
import type { ContractHarness, ContractScenario } from "../contract/suite.ts";
import { buildProviderEnv } from "../process/env.ts";
import { createProcessLauncher } from "../process/spawn.ts";
import { createFakeAdapter } from "./adapter.ts";
import { type FakeScript, turn } from "./script.ts";

export const CONTRACT_SCRIPTS: Record<ContractScenario, FakeScript> = {
  stream: {
    turns: [turn().text("Hello from the fake provider.", { chunk: 5 }).usage(120, 8, 0.0004)],
  },
  slow: {
    turns: [turn().text("Working…").sleep(400).text(" done.").usage(10, 2)],
  },
  longTool: {
    turns: [
      turn().tool("cmd-1", "command", "Run a long build", { cmd: "pnpm build" }).sleep(60_000),
    ],
  },
  approval: {
    turns: [
      turn()
        .tool("cmd-1", "command", "Delete the cache", { cmd: "rm -rf .cache" })
        .approval("appr-1", "Run rm -rf .cache?", "rm -rf .cache")
        .toolEnd("cmd-1")
        .text("Deleted."),
    ],
  },
  question: {
    turns: [turn().question("ask-1", "Which database?", ["Postgres", "SQLite"]).text("Using it.")],
  },
  crash: {
    turns: [turn().text("Starting…").step({ op: "exit", code: 7, stderr: "fatal: out of memory" })],
  },
  usageLimit: {
    turns: [
      turn().end("failed", {
        kind: "usageLimit",
        message: "You've hit your usage limit.",
        retryAt: "2026-12-19T18:00:00.000Z",
      }),
    ],
  },
  resume: {
    session: { sessionId: "fake-resumable-1" },
    turns: [turn().text("Noted: 7.")],
    resumeTurns: [turn().text("It was 7.")],
  },
  steer: {
    turns: [turn().text("Waiting for your note…").step({ op: "waitSteer" }).text("Got it.")],
  },
};

/** Options for opening a fake session in tests: a direct launcher and a minimal env. */
export function fakeOpenOptions(extra: Partial<OpenOptions> = {}): OpenOptions {
  return {
    cwd: process.cwd(),
    model: "fake-model",
    permissionMode: "ask",
    env: buildProviderEnv({ parent: process.env }),
    launcher: createProcessLauncher(),
    ...extra,
  };
}

export function fakeContractHarness(
  overrides: Partial<Record<ContractScenario, FakeScript>> = {},
): ContractHarness {
  const scripts = { ...CONTRACT_SCRIPTS, ...overrides };
  return {
    name: "fake",
    open: (scenario) =>
      createFakeAdapter({ script: scripts[scenario], closeGraceMs: 500 }).open(fakeOpenOptions()),
    resume: (sessionId) =>
      createFakeAdapter({ script: scripts.resume, closeGraceMs: 500 }).resume(
        sessionId,
        fakeOpenOptions(),
      ),
  };
}
