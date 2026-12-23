// How the user's Codex was installed decides how it's updated (Settings › Updates). A wrong guess
// updates another copy, asks for administrator rights, or replaces files under a running agent.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessLauncher, ProviderProcess } from "@mythra/provider-kit";
import { afterAll, expect, it } from "vitest";
import { createCodexAdapter } from "./adapter.ts";
import type { FoundCodex } from "./discovery.ts";
import { codexUpdates, installedCodex } from "./updates.ts";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/codex/update.json", import.meta.url), "utf8"),
);
const HOME = "C:\\Users\\sam";
const dir = mkdtempSync(join(tmpdir(), "mythra-codex-update-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const installed = (path: string, source: FoundCodex["source"]) =>
  installedCodex(
    { path, source, version: "0.177.1", identity: "x" },
    {
      platform: "win32",
      parent: { ProgramFiles: "C:\\Program Files" },
      env: { Path: "C:\\bin" },
      homeDir: HOME,
    },
  );

// quirk: CODEX-074, CODEX-075
it("updates each install the way it was made, and leaves the rest to the user", async () => {
  // The launcher's link leads to the release's own folder; here the folder is named directly.
  const bin = `${HOME}\\.codex\\packages\\standalone\\releases\\0.177.1\\bin`;
  const own = installed(`${bin}\\codex.exe`, "official");
  expect(own).toMatchObject({ sideBySide: true, command: "codex update" });
  expect(own.run?.command).toEqual({ kind: "argv", file: `${bin}\\codex.exe`, args: ["update"] });
  expect(own.run?.env.Path).toBe(`${bin};C:\\bin`);

  const pkg = "node_modules\\@openai\\codex\\vendor\\codex.exe";
  const npm = installed(`${HOME}\\AppData\\Roaming\\npm\\${pkg}`, "npm");
  expect(npm).toMatchObject({ sideBySide: false, method: "npm" });
  expect(npm.run?.command).toEqual({ kind: "shell", line: "npm install -g @openai/codex@latest" });
  expect(npm.run?.env.npm_config_prefix).toBe(`${HOME}\\AppData\\Roaming\\npm`);

  const winget = `${HOME}\\AppData\\Local\\Microsoft\\WinGet\\Packages\\OpenAI.Codex_x\\codex.exe`;
  expect(installed(winget, "path").command).toBe("winget upgrade --id OpenAI.Codex --exact");

  // Administrator rights, pnpm, a path the user set, and a program nobody knows: no button.
  for (const [path, source] of [
    [`C:\\Program Files\\nodejs\\${pkg}`, "npm"],
    [`${HOME}\\AppData\\Local\\pnpm\\global\\5\\${pkg}`, "path"],
    [`${HOME}\\AppData\\Roaming\\npm\\${pkg}`, "override"],
    ["C:\\tools\\codex.exe", "path"],
  ] as const) {
    const other = installed(path, source);
    expect(other.run).toBeNull();
    expect(other.note).toBeTruthy();
  }

  const get = (async () => Response.json(FIXTURE.channel)) as unknown as typeof fetch;
  expect(await own.latest(get)).toBe("0.179.0");
  const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
  await expect(own.latest(down)).rejects.toThrow("503");
});

// quirk: CODEX-046, CODEX-075
it("says why an update failed in plain words", () => {
  const u = codexUpdates({ homeDir: HOME, platform: "win32", release: async () => {} });
  expect(u.explain?.(FIXTURE.undetected)).toMatch(/couldn't tell how it was installed/);
  expect(u.explain?.(FIXTURE.checksum)).toMatch(/checksum/);
  expect(u.explain?.(FIXTURE.npmInUse)).toMatch(/still open somewhere/);
  expect(u.explain?.("something else")).toBeNull();
});

// quirk: CODEX-029
it("finds Codex again once another program is at its path", async () => {
  const exe = join(dir, "codex.exe");
  writeFileSync(exe, "one");
  let version = "0.177.1";
  const launcher: ProcessLauncher = {
    contained: false,
    spawn: () =>
      ({
        pid: 1,
        contained: false,
        lines: (async function* () {
          yield `codex-cli ${version}`;
        })(),
        exited: Promise.resolve({ code: 0, signal: null }),
        hasExited: () => true,
        write: async () => {},
        endInput: () => {},
        stderrTail: () => "",
        kill: () => {},
      }) satisfies ProviderProcess,
  };
  const adapter = createCodexAdapter({ homeDir: dir });
  const ctx = {
    env: { MYTHRA_CODE_CODEX_PATH: exe },
    platform: process.platform,
    homeDir: dir,
    launcher,
  };
  expect((await adapter.locate(ctx)).version).toBe("0.177.1");
  version = "0.179.0";
  expect((await adapter.locate(ctx)).version).toBe("0.177.1");
  writeFileSync(exe, "another");
  expect((await adapter.locate(ctx)).version).toBe("0.179.0");
  await adapter.dispose();
});

// quirk: PLATFORM-049
it("gives a new version's first start the time the engine allows", async () => {
  const exe = join(dir, "slow-codex.exe");
  writeFileSync(exe, "new");
  const launcher: ProcessLauncher = {
    contained: false,
    spawn: () => {
      let resolve = () => {};
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      const timer = setTimeout(resolve, 50);
      return {
        pid: 1,
        contained: false,
        lines: (async function* () {
          await promise;
          yield "codex-cli 0.180.0";
        })(),
        exited: promise.then(() => ({ code: 0, signal: null })),
        hasExited: () => false,
        write: async () => {},
        endInput: () => {},
        stderrTail: () => "",
        kill: () => {
          clearTimeout(timer);
          resolve();
        },
      } satisfies ProviderProcess;
    },
  };
  const u = codexUpdates({ homeDir: dir, platform: process.platform, release: async () => {} });
  const env = { MYTHRA_CODE_CODEX_PATH: exe };
  const ctx = { env, platform: process.platform, homeDir: dir, launcher };
  expect(await u.inspect({ ...ctx, startMs: 1 })).toBeNull();
  expect((await u.inspect({ ...ctx, startMs: 60_000 }))?.version).toBe("0.180.0");
});
