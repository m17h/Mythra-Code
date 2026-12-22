// AGENTS.md › Releases: a step that hits its time limit stops, and prints its name and its log.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSteps, StepError } from "./steps.mjs";

const realTimeout = globalThis.setTimeout;
/** Polls until `check` gives something. The test's own limit is the hang detector. */
async function until(check) {
  for (;;) {
    const found = check();
    if (found) return found;
    await new Promise((r) => realTimeout(r, 10));
  }
}

let logDir;
beforeEach(() => {
  logDir = mkdtempSync(join(tmpdir(), "mythra-steps-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(logDir, { recursive: true, force: true });
});

it("stops a command at its limit, with the processes it started, and shows its log", async () => {
  // The step's clock is the test's: the limit comes once both processes run, on a busy PC too.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const said = [];
  const steps = createSteps({ logDir, print: (line) => said.push(line) });
  // The grandchild keeps the output open: only ending the whole tree ends the step.
  const hang = "setInterval(() => {}, 1000)";
  const parent = `
    const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(hang)}], { stdio: "inherit" });
    console.log("grandchild " + child.pid);
    ${hang}`;
  const run = steps.run("wait for nothing", process.execPath, ["-e", parent], { limitMs: 60_000 });
  const stopped = expect(run).rejects.toThrow(StepError);
  const log = join(logDir, "01-wait-for-nothing.log");
  const pid = () => existsSync(log) && readFileSync(log, "utf8").match(/^grandchild (\d+)$/m);
  const grandchild = Number((await until(pid))[1]);

  vi.advanceTimersByTime(60_000);
  await stopped;
  const text = said.join("\n");
  expect(text).toContain("✖ wait for nothing: stopped at its limit of 60.0 s");
  expect(text).toContain(`│ grandchild ${grandchild}`);
  expect(text).toContain(log);
  await until(() => !isRunning(grandchild));
});

function isRunning(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
