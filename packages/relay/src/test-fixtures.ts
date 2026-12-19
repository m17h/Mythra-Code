// Temp-folder fixtures for this package's tests. Every path lives under a fresh temp folder; no
// test touches the real home folder, AppData or Relay library.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RelayEnv } from "./env.ts";

export interface Fixture {
  root: string;
  home: string;
  env: RelayEnv;
  configDir: string;
  library: string;
  checkout: string;
  claudeSkills: string;
  agentsSkills: string;
  codexSkills: string;
  cleanup(): void;
}

export function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "mythra-relay-"));
  const home = join(root, "home");
  const appData = join(home, "AppData", "Roaming");
  const checkout = join(root, "repo");
  mkdirSync(join(checkout, ".git"), { recursive: true });
  mkdirSync(appData, { recursive: true });
  return {
    root,
    home,
    env: { home, platform: "win32", appData },
    configDir: join(appData, "com.mythra.agentrelay"),
    library: join(home, ".mythra", "library"),
    checkout,
    claudeSkills: join(home, ".claude", "skills"),
    agentsSkills: join(home, ".agents", "skills"),
    codexSkills: join(home, ".codex", "skills"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export interface SkillOpts {
  description?: string;
  /** Writes the agents' own by-name switches, as Relay does for manual skills. */
  manual?: boolean;
  /** Frontmatter `name`, when it differs from the folder. */
  name?: string;
}

export function writeSkill(dir: string, opts: SkillOpts = {}): string {
  const name = opts.name ?? dir.split(/[\\/]/).at(-1) ?? "skill";
  const lines = ["---", `name: ${name}`, `description: ${opts.description ?? `Does ${name}.`}`];
  if (opts.manual) lines.push("disable-model-invocation: true");
  write(join(dir, "SKILL.md"), `${lines.join("\n")}\n---\n\n# ${name}\n`);
  if (opts.manual)
    write(join(dir, "agents", "openai.yaml"), "policy:\n  allow_implicit_invocation: false\n");
  return dir;
}

/** A directory link: a junction on Windows (no admin needed), a symlink elsewhere. */
export function linkDir(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, "junction");
}

/** A real directory symlink; false where the OS refuses (Windows without Developer Mode). */
export function trySymlinkDir(target: string, path: string): boolean {
  mkdirSync(dirname(path), { recursive: true });
  try {
    symlinkSync(target, path, "dir");
    return true;
  } catch {
    return false;
  }
}

/** Whether this machine lets a test create a directory symlink (probed in a throwaway folder). */
export function canSymlinkDirs(): boolean {
  const probe = mkdtempSync(join(tmpdir(), "mythra-relay-probe-"));
  try {
    return trySymlinkDir(probe, join(probe, "link"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

export interface AgentOpts {
  enabled?: boolean;
  skillsDir?: string;
  globalFilePath?: string;
}

/** settings.json shaped like the one on Morgan's PC (Codex skills in ~/.agents/skills). */
export function writeSettings(
  fx: Fixture,
  over: { libraryPath?: string; claude?: AgentOpts; codex?: AgentOpts; extra?: object } = {},
): void {
  const agent = (o: AgentOpts | undefined, skillsDir: string, globalFilePath: string) => ({
    enabled: o?.enabled ?? true,
    skillsDir: o?.skillsDir ?? skillsDir,
    globalFilePath: o?.globalFilePath ?? globalFilePath,
  });
  const settings = {
    machineName: "Test-PC",
    libraryPath: over.libraryPath ?? fx.library,
    linkMode: "link",
    agents: {
      claude: agent(over.claude, fx.claudeSkills, join(fx.home, ".claude", "CLAUDE.md")),
      codex: agent(over.codex, fx.agentsSkills, join(fx.home, ".codex", "AGENTS.md")),
    },
    sync: { git: { enabled: false, remoteUrl: "" } },
    ...over.extra,
  };
  write(join(fx.configDir, "settings.json"), JSON.stringify(settings, null, 2));
}

export function writeState(fx: Fixture, state: object): void {
  write(join(fx.configDir, "state.json"), JSON.stringify({ machineId: "m1", ...state }));
}

export function writeLibrary(
  fx: Fixture,
  lib: { skills?: Record<string, object>; options?: object; path?: string } = {},
): void {
  const options = { defaultInvocation: "auto", manualMode: "builtin", instructionsBlock: false };
  const doc = { version: 2, skills: lib.skills ?? {}, options: { ...options, ...lib.options } };
  const path = lib.path ?? fx.library;
  write(join(path, "library.json"), JSON.stringify(doc));
  mkdirSync(join(path, "skills"), { recursive: true });
  mkdirSync(join(path, "machines"), { recursive: true });
}

/** Relay's helper skill as the app writes it: a real folder with the marker and both scripts. */
export function writeHelper(skillsDir: string, marker = true): void {
  const dir = join(skillsDir, "agent-relay");
  writeSkill(dir, { description: "Sync this computer with Agent Relay." });
  write(join(dir, "scripts", "relay.ps1"), "# test\n");
  write(join(dir, "scripts", "relay.sh"), "# test\n");
  if (marker) write(join(dir, ".agent-relay-builtin"), "Installed by a test.\n");
}
