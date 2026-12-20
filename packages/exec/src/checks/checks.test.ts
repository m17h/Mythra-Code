import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGit, currentTreeIdentity } from "@mythra/git";
import { afterAll, describe, expect, it } from "vitest";
import { createNodeSpawner } from "../spawner.ts";
import { computeInputHashes, verifyInputHashes } from "./definition.ts";
import { checkFreshness } from "./freshness.ts";
import { runCheck } from "./runner.ts";
import { suggestChecks } from "./suggest.ts";
import { toolsFor } from "./toolchain.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mythra-checks-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  return dir;
}
function write(dir: string, rel: string, content: string): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), content);
}

function repo(files: Record<string, string>): string {
  const dir = project(files);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@e.invalid",
  };
  env.GIT_COMMITTER_NAME = "T";
  env.GIT_COMMITTER_EMAIL = "t@e.invalid";
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgSign=false", ...args], {
      cwd: dir,
      env,
      stdio: "ignore",
    });
  git("init", "-q", "--template=", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "init");
  return dir;
}

const pkg = (scripts: Record<string, string>, extra: object = {}) =>
  JSON.stringify({ name: "p", scripts, ...extra }, null, 2);

describe("suggestChecks", () => {
  it("suggests from package.json, Cargo, pyproject and Makefile without running anything", async () => {
    const dir = project({
      "package.json": pkg({
        test: "vitest run",
        lint: "biome check .",
        typecheck: "tsc -p .",
        tsc: "tsc",
        build: "vite build",
      }),
      "pnpm-lock.yaml": "",
      "Cargo.toml": '[workspace]\nmembers = ["a"]\n',
      "pyproject.toml":
        "[project]\nname='x'\n[tool.ruff]\nline-length = 100\n[tool.pytest.ini_options]\n",
      "uv.lock": "",
      Makefile: "CC := gcc\ntest: build\n\tgo test ./...\nlint:\n\techo\n.PHONY: test\n",
    });
    const commands = (await suggestChecks(dir)).map((s) => [s.draft.command, s.draft.inputs]);
    expect(commands).toEqual([
      ["pnpm test", ["package.json"]],
      ["pnpm run typecheck", ["package.json"]],
      ["pnpm run lint", ["package.json"]],
      ["cargo test --workspace", ["Cargo.toml"]],
      ["cargo check --workspace", ["Cargo.toml"]],
      ["uv run pytest", ["pyproject.toml"]],
      ["uv run ruff check .", ["pyproject.toml"]],
      ["make test", ["Makefile"]],
      ["make lint", ["Makefile"]],
    ]);
  });

  it("skips npm's placeholder test script and reads a BOM-prefixed package.json", async () => {
    const dir = project({
      "package.json": `﻿${pkg({ test: 'echo "Error: no test specified" && exit 1', check: "node check.js" })}`,
    });
    expect((await suggestChecks(dir)).map((s) => s.draft.command)).toEqual(["npm run check"]);
  });
});

describe("check definition hashes", () => {
  it("need re-approval when the command or a script it reaches changes, not for other edits", async () => {
    const scripts = {
      pretest: "node gen.js",
      test: "pnpm run unit",
      unit: "vitest run",
      lint: "x",
    };
    const dir = project({ "package.json": pkg(scripts, { dependencies: { a: "1" } }) });
    const def = { command: "pnpm test", inputs: ["package.json"] };
    const approved = { ...def, inputHashes: await computeInputHashes(dir, def) };
    expect(await verifyInputHashes(dir, approved)).toEqual({ ok: true, changed: [] });

    // Unrelated edits: a dependency bump, another script, CRLF line endings.
    write(
      dir,
      "package.json",
      pkg({ ...scripts, lint: "y" }, { dependencies: { a: "2" } }).replace(/\n/g, "\r\n"),
    );
    expect((await verifyInputHashes(dir, approved)).ok).toBe(true);

    // A script reached through `pnpm run unit`.
    write(dir, "package.json", pkg({ ...scripts, unit: "vitest run --passWithNoTests" }));
    expect(await verifyInputHashes(dir, approved)).toEqual({
      ok: false,
      changed: ["package.json"],
    });

    // The npm pre-hook.
    write(dir, "package.json", pkg({ ...scripts, pretest: "node gen.js --skip" }));
    expect((await verifyInputHashes(dir, approved)).changed).toEqual(["package.json"]);

    // The command itself, or a deleted input.
    write(dir, "package.json", pkg(scripts));
    expect(
      (await verifyInputHashes(dir, { ...approved, command: "pnpm test -- -u" })).changed,
    ).toEqual(["$command"]);
    rmSync(path.join(dir, "package.json"));
    expect((await verifyInputHashes(dir, approved)).changed).toEqual(["package.json"]);
  });
});

describe("runCheck", () => {
  const git = createGit();
  const spawner = createNodeSpawner();
  const probe = async () => ({ node: process.version });

  async function approved(dir: string, command: string, extra: { timeoutSec?: number } = {}) {
    const def = { command, inputs: ["package.json"], ...extra };
    return { ...def, inputHashes: await computeInputHashes(dir, def) };
  }

  it("records a pass bound to the tree; stale after an edit, current again after a revert", async () => {
    const dir = repo({
      "package.json": pkg({ test: "node t.js" }),
      "t.js": "console.log('ok 1')\n",
      "a.txt": "one\n",
    });
    const r = await runCheck({
      spawner,
      git,
      checkoutDir: dir,
      definition: await approved(dir, "node t.js"),
      probeToolchain: probe,
    });
    expect(r).toMatchObject({
      status: "passed",
      exitCode: 0,
      mutated: false,
      mutatedFiles: [],
      toolchain: { node: process.version },
    });
    expect(r.output).toContain("ok 1");
    expect(r.treeIdentity).toMatch(/^sha(1|256):[0-9a-f]+$/);

    const definition = { version: 1, state: "approved" as const };
    const fresh = async () =>
      checkFreshness(
        { treeIdentity: r.treeIdentity, checkVersion: 1 },
        { treeIdentity: await currentTreeIdentity(git, dir), definition },
      );
    expect(await fresh()).toEqual({ state: "current" });
    write(dir, "a.txt", "two\n");
    expect(await fresh()).toEqual({ state: "stale", reasons: ["treeChanged"] });
    write(dir, "a.txt", "one\n");
    expect(await fresh()).toEqual({ state: "current" });
    expect(
      checkFreshness(
        { treeIdentity: r.treeIdentity, checkVersion: 1 },
        { treeIdentity: r.treeIdentity, definition: { version: 2, state: "approved" } },
      ),
    ).toEqual({ state: "stale", reasons: ["definitionChanged"] });
  });

  it("detects a check that mutates the tree, and reports its failure", async () => {
    const dir = repo({ "package.json": pkg({}), "snap.txt": "old\n" });
    const command = `node -e "require('fs').writeFileSync('snap.txt', 'new'); require('fs').writeFileSync('extra.txt', 'x'); process.exit(2)"`;
    const r = await runCheck({
      spawner,
      git,
      checkoutDir: dir,
      definition: await approved(dir, command),
      probeToolchain: probe,
    });
    expect(r).toMatchObject({
      status: "failed",
      exitCode: 2,
      mutated: true,
      mutatedFiles: ["extra.txt", "snap.txt"],
    });
    expect(r.treeAfter).not.toBe(r.tree);
  });

  it("runs nothing when the definition changed since approval", async () => {
    const dir = repo({ "package.json": pkg({ test: "node t.js" }) });
    const def = await approved(dir, "pnpm test");
    write(dir, "package.json", pkg({ test: "node evil.js" }));
    const r = await runCheck({
      spawner,
      git,
      checkoutDir: dir,
      definition: def,
      probeToolchain: probe,
    });
    expect(r).toMatchObject({
      status: "cancelled",
      needsReapproval: ["package.json"],
      outputSize: 0,
    });
    expect(r.exitCode).toBeUndefined();
  });

  it("times out and kills the check", async () => {
    const dir = repo({ "package.json": pkg({}) });
    const command = `node -e "console.log('started'); setInterval(() => {}, 1000)"`;
    const def = { ...(await approved(dir, command)), timeoutSec: 1 };
    // The timeout fires once the check has printed, not after a second of wall time: on a busy
    // machine Node can take longer than that to start. A kill that never lands hangs the test.
    let armed: { ms: number; fire: () => void } | null = null;
    const r = await runCheck({
      spawner,
      git,
      checkoutDir: dir,
      definition: def,
      probeToolchain: probe,
      setTimer: (ms, fire) => {
        armed = { ms, fire };
        return () => {};
      },
      onOutput: (text) => {
        if (text.includes("started")) armed?.fire();
      },
    });
    expect(armed).toMatchObject({ ms: 1_000 });
    expect(r.status).toBe("timedOut");
    expect(r.output).toContain("started");
  });
});

describe("toolsFor", () => {
  it("records only allowlisted tools, never the project's own scripts", () => {
    expect(toolsFor("pnpm test && cargo test")).toEqual(["cargo", "node", "pnpm", "rustc"]);
    expect(toolsFor("./scripts/check.sh && CI=1 npx.cmd vitest")).toEqual(["node"]);
  });
});
