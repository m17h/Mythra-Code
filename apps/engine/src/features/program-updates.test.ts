// Settings › Updates on a real engine, with stand-ins for the installed programs and a fake npm: never
// the user's Claude Code or Codex. What may not go wrong: an update that replaces files while an
// agent runs on them, a failed one reading as done (or without its log), one that never ends, and
// npm changing another copy than the one that runs.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { engine } from "@mythra/core";
import type { ProgramUpdates, ThreadSnapshot } from "@mythra/protocol";
import { hold, npmMethod, type UpdateSupport } from "@mythra/provider-kit";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type FakeProgram, fakeProgram } from "../dev/fake-program.ts";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

let dir: string;
let h: FeatureHarness;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mythra-programs-"));
});
afterEach(async () => {
  await h?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const codex = (o: Partial<FakeProgram> = {}) =>
  fakeProgram(dir, {
    program: "codex",
    name: "Codex",
    installed: "0.177.1",
    newest: "0.179.0",
    sideBySide: false,
    outcome: "ok",
    ...o,
  });

async function start(program: UpdateSupport, o: HarnessOptions = {}): Promise<void> {
  h = await FeatureHarness.start({ programs: { codex: program }, ...o });
}

async function row() {
  const { updates } = (await h.engine.snapshot("updates")).snapshot as { updates: ProgramUpdates };
  const [program] = updates.programs;
  if (!program) throw new Error("no program");
  return program;
}
const checked = () =>
  until(async () => {
    const r = await row();
    return r.latest ? r : null;
  });
const ended = () =>
  until(async () => {
    const { run, ...r } = await row();
    return run && run.state !== "running" ? { ...r, run } : null;
  });
const turn = async (threadId: string) =>
  ((await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot).turns.at(-1);
const run = (whileRunning?: boolean) =>
  h.dispatch("updates.run", { provider: "codex", ...(whileRunning ? { whileRunning } : {}) });

it("asks for the newest version once an hour, or when told to, and updates with its log", async () => {
  const program = codex();
  await start(program);
  expect(await checked()).toMatchObject({ installed: "0.177.1", latest: "0.179.0", newer: true });
  // Every read of the topic above looked at the program; only the first asked for the version.
  expect(program.asks()).toBe(1);
  await h.ok("updates.check", {});
  await until(() => program.asks() === 2);

  await h.ok("updates.run", { provider: "codex" });
  const done = await ended();
  expect(done).toMatchObject({
    installed: "0.179.0",
    newer: false,
    run: { state: "succeeded", from: "0.177.1", to: "0.179.0", problem: null },
  });
  // Terminal codes and the progress bar's earlier states are gone.
  expect(done.run.log).toContain("Downloading 0.179.0\n100%\n");
  await until(() => h.programChanges.length > 0);
  expect(h.programChanges).toEqual(["codex"]);
  expect((await run()).ok).toBe(false);
});

it("never replaces files under a running agent, and idle threads open the new program", async () => {
  const working = hold();
  await start(codex(), {
    codex: { turns: [{ steps: [working.step, { op: "text", text: "done" }] }] },
  });
  const { threadId } = await h.thread(await h.project(), "codex", "go");
  await until(async () => (await turn(threadId))?.status === "running");
  await checked();
  expect(await h.query("updates.agents", { provider: "codex" })).toEqual({ running: 1 });
  for (const sure of [false, true]) {
    const r = await run(sure);
    expect(r).toMatchObject({
      ok: false,
      error: { data: { details: { state: "agentsRunning" } } },
    });
  }
  working.release();
  await until(async () => (await turn(threadId))?.status === "completed");
  await h.ok("updates.run", { provider: "codex" });
  expect((await ended()).run.state).toBe("succeeded");
  // The idle session was closed for it, so the next message opens one, on the same conversation.
  const before = h.opened.length;
  await h.ok("turn.send", { threadId, input: { text: "again" } });
  await until(async () => (await turn(threadId))?.seq === 2);
  await until(async () => (await turn(threadId))?.status === "completed");
  expect(h.opened.length).toBe(before + 1);
  expect(h.opened.at(-1)?.resumeId).toBeTruthy();
});

it("lets agents finish on the old version when the new one installs beside it", async () => {
  const working = hold();
  await start(codex({ sideBySide: true }), {
    codex: { turns: [{ steps: [working.step, { op: "text", text: "done" }] }] },
  });
  const { threadId } = await h.thread(await h.project(), "codex", "go");
  await until(async () => (await turn(threadId))?.status === "running");
  await checked();
  expect((await run()).ok).toBe(false);
  expect((await run(true)).ok).toBe(true);
  expect((await ended()).run.state).toBe("succeeded");
  expect((await turn(threadId))?.status).toBe("running");
  working.release();
  await until(async () => (await turn(threadId))?.status === "completed");
});

it("says in plain words why an update failed, and keeps what it printed", async () => {
  await start(codex({ outcome: "fail" }));
  await checked();
  await h.ok("updates.run", { provider: "codex" });
  const failed = await ended();
  expect(failed).toMatchObject({ installed: "0.177.1", newer: true, run: { state: "failed" } });
  expect(failed.run.problem).toMatch(/^Codex is still open somewhere/);
  expect(failed.run.log).toContain("EBUSY");
});

// quirk: CLAUDE-088, PLATFORM-049
it("is done once the new version answers, however slowly the update exits or that one starts", async () => {
  await start(codex({ sideBySide: true, lingerMs: 60_000, firstStartMs: 30_000 }));
  await checked();
  await h.ok("updates.run", { provider: "codex" });
  expect((await ended()).run).toMatchObject({ state: "succeeded", to: "0.179.0", problem: null });
  // Its process is still the engine's: it keeps the engine up, and ends with it.
  expect((h.features.checks as engine.FeaturePort).activeWork?.()).toBe(1);
});

it("stops an update that takes too long", async () => {
  await start(codex({ outcome: "hang" }), { updateTimeoutMs: 1_000 });
  await checked();
  await h.ok("updates.run", { provider: "codex" });
  const failed = await ended();
  expect(failed.run).toMatchObject({ state: "failed", to: "0.177.1" });
  expect(failed.run.problem).toMatch(/^It took longer than/);
});

// quirk: PLATFORM-046
it("has npm update the copy that runs, whatever npm's own prefix is", async () => {
  const win = process.platform === "win32";
  const prefix = join(dir, "used prefix");
  const pkg = join(prefix, ...(win ? [] : ["lib"]), "node_modules", "@openai", "codex");
  const bin = join(dir, "bin");
  mkdirSync(pkg, { recursive: true });
  mkdirSync(bin);
  const version = join(pkg, "version");
  writeFileSync(version, "0.177.1");
  // A fake npm on PATH that installs where the real one would: under its prefix.
  const js = join(bin, "npm.mjs");
  writeFileSync(
    js,
    `import { writeFileSync } from "node:fs";
     import { join } from "node:path";
     const at = [process.env.npm_config_prefix, ...${JSON.stringify(win ? [] : ["lib"])}];
     writeFileSync(join(...at, "node_modules", "@openai", "codex", "version"), "0.179.0");
     console.log("npm " + process.argv.slice(2).join(" "));`,
  );
  const npm = join(bin, win ? "npm.cmd" : "npm");
  const node = process.execPath;
  writeFileSync(
    npm,
    win ? `@"${node}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${node}" "${js}" "$@"\n`,
  );
  if (!win) chmodSync(npm, 0o755);
  const path = `${bin}${delimiter}${process.env.PATH}`;
  await start({
    program: "codex",
    async inspect() {
      const method = npmMethod(
        {
          real: join(pkg, "bin", "codex.exe"),
          platform: process.platform,
          parent: {},
          env: { PATH: path, SystemRoot: process.env.SystemRoot ?? "" },
          homeDir: dir,
        },
        "@openai/codex",
      );
      if (!method) return null;
      const at = readFileSync(version, "utf8");
      return { path: pkg, version: at, ...method, latest: async () => "0.179.0" };
    },
  });
  expect(await checked()).toMatchObject({
    method: "npm",
    agents: "block",
    command: "npm install -g @openai/codex@latest",
  });
  await h.ok("updates.run", { provider: "codex" });
  const done = await ended();
  expect(done.run).toMatchObject({ state: "succeeded", to: "0.179.0" });
  expect(done.run.log).toContain("npm install -g @openai/codex@latest");
});
