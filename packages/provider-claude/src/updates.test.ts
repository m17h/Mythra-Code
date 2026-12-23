// How the user's Claude Code was installed decides how it's updated (Settings › Updates), and its
// release channel which version is the newest: `claude update` never goes past that one.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import type { ResolvedBinary } from "./binary.ts";
import { claudeUpdates, installedClaude } from "./updates.ts";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/claude/update.json", import.meta.url), "utf8"),
);
const HOME = "C:\\Users\\sam";
const configDir = mkdtempSync(join(tmpdir(), "mythra-claude-update-"));
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

const installed = (path: string, source: ResolvedBinary["source"] = "path") =>
  installedClaude(
    { path, version: "2.1.346", source },
    { platform: "win32", parent: {}, env: {}, homeDir: HOME, configDir },
  );
const asked: string[] = [];
const get = (async (url: string) => {
  asked.push(url);
  return new Response(FIXTURE.channel);
}) as unknown as typeof fetch;

// quirk: CLAUDE-083
it("updates each install the way it was made, on the user's channel", async () => {
  const exe = `${HOME}\\.local\\bin\\claude.exe`;
  const own = installed(exe, "native");
  expect(own).toMatchObject({ sideBySide: true, command: "claude update" });
  expect(own.run?.command).toEqual({ kind: "argv", file: exe, args: ["update"] });
  expect(await own.latest(get)).toBe("2.1.356");
  writeFileSync(join(configDir, "settings.json"), '{"autoUpdatesChannel":"stable"}');
  await installed(exe, "native").latest(get);
  expect(asked.map((u) => u.split("/").at(-1))).toEqual(["latest", "stable"]);

  const npm = installed(
    `${HOME}\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`,
    "npm",
  );
  expect(npm).toMatchObject({
    sideBySide: false,
    command: "npm install -g @anthropic-ai/claude-code@stable",
  });
  const winget = "C:\\u\\WinGet\\Packages\\Anthropic.ClaudeCode_x\\claude.exe";
  expect(installed(winget).command).toBe("winget upgrade --id Anthropic.ClaudeCode --exact");
  expect(installed("C:\\tools\\claude.exe").run).toBeNull();
  expect(installed(exe, "custom").run).toBeNull();
});

// quirk: CLAUDE-088
it("knows from what it printed that the new version is in place", () => {
  const { finished } = claudeUpdates(async () => null, "win32");
  const lines: string[] = FIXTURE.recorded.split(/(?<=\n)/);
  expect(finished?.(lines.slice(0, -1).join(""))).toBe(false);
  expect(finished?.(lines.join(""))).toBe(true);
  expect(finished?.(FIXTURE.busy)).toBe(false);
});

// quirk: CLAUDE-084
it("says why an update failed in plain words", () => {
  const { explain } = claudeUpdates(async () => null, "win32");
  expect(explain?.(FIXTURE.busy)).toMatch(/updating right now/);
  expect(explain?.(FIXTURE.permission)).toMatch(/may not change the folder/);
});
