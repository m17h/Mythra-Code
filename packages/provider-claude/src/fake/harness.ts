// Runs the Claude adapter against the fake CLI: the real Agent SDK, our spawn bridge and the real
// parser, with `claude` replaced by fake-cli.ts playing a fixture or a synthetic scenario.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildProviderEnv,
  builtScript,
  type ContractHarness,
  type ContractScenario,
  createProcessLauncher,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderAdapter,
} from "@mythra/provider-kit";
import { createClaudeAdapter } from "../adapter.ts";
import type { ClaudeKeyOptions } from "../api-key.ts";

export const FAKE_CLI_PATH = builtScript(new URL("./fake-cli.ts", import.meta.url));
export const FIXTURE_DIR = fileURLToPath(new URL("../../fixtures/claude/", import.meta.url));

/** Recorded fixtures by contract scenario; the rest are synthetic. */
export const RECORDED: Partial<Record<ContractScenario, string>> = {
  stream: "stream.jsonl",
  approval: "approval.jsonl",
  longTool: "interrupt.jsonl",
};

export function fakeSpec(scenario: string): string {
  const file = RECORDED[scenario as ContractScenario];
  const path = file ? `${FIXTURE_DIR}${file}` : null;
  return path && existsSync(path) ? `file:${path}` : `scenario:${scenario}`;
}

/** A launcher that runs fake-cli.ts with the SDK's arguments, whatever command it asked for. */
export function fakeLauncher(spec: string): ProcessLauncher {
  const real = createProcessLauncher();
  return {
    contained: false,
    spawn: (s) =>
      real.spawn({
        ...s,
        command: process.execPath,
        args: ["--disable-warning=ExperimentalWarning", FAKE_CLI_PATH, ...s.args],
        env: { ...s.env, MYTHRA_CLAUDE_FAKE: spec },
      }),
  };
}

/** The key options are for API-key billing (a saved key, Anthropic's key check). */
export function fakeClaudeAdapter(key: ClaudeKeyOptions = {}): ProviderAdapter {
  return createClaudeAdapter({
    ...key,
    // Any existing file: the SDK checks the path, the launcher replaces the command.
    executablePath: process.execPath,
    isolated: () => true,
    closeGraceMs: 1_000,
    openTimeoutMs: 10_000,
  });
}

export function fakeOpenOptions(spec: string, permissionMode = "default"): OpenOptions {
  return {
    cwd: process.cwd(),
    model: "haiku",
    permissionMode,
    env: buildProviderEnv({ parent: process.env }),
    launcher: fakeLauncher(spec),
  };
}

export function claudeContractHarness(): ContractHarness {
  const adapter = fakeClaudeAdapter();
  return {
    name: "claude (fake CLI)",
    open: (scenario) => adapter.open(fakeOpenOptions(fakeSpec(scenario))),
    resume: (id) => adapter.resume(id, fakeOpenOptions(fakeSpec("resume"))),
  };
}
