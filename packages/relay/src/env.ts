// Where things live. Every function in this package takes a `RelayEnv` so tests can point it at a
// temp folder; only `defaultRelayEnv()` looks at the real machine.
import { homedir } from "node:os";
import { join } from "node:path";

export type Provider = "claude" | "codex";
export const PROVIDERS: readonly Provider[] = ["claude", "codex"];

export interface RelayEnv {
  /** The user's home folder (`~`). */
  home: string;
  /** Decides where Relay's config lives and which helper script `syncNow` runs. */
  platform: NodeJS.Platform;
  /** Windows Roaming AppData (`%APPDATA%`). Defaults to `<home>/AppData/Roaming`. */
  appData?: string | undefined;
  /** `CODEX_HOME`. Defaults to `<home>/.codex`. */
  codexHome?: string | undefined;
}

export function defaultRelayEnv(): RelayEnv {
  return {
    home: homedir(),
    platform: process.platform,
    appData: process.env.APPDATA || undefined,
    codexHome: process.env.CODEX_HOME || undefined,
  };
}

/** Agent Relay's config folder: Tauri's `app_config_dir` for `com.mythra.agentrelay`. */
export function relayConfigDir(env: RelayEnv): string {
  const id = "com.mythra.agentrelay";
  switch (env.platform) {
    case "win32":
      return join(env.appData ?? join(env.home, "AppData", "Roaming"), id);
    case "darwin":
      return join(env.home, "Library", "Application Support", id);
    default:
      return join(env.home, ".config", id);
  }
}

export function codexHomeDir(env: RelayEnv): string {
  return env.codexHome ?? join(env.home, ".codex");
}

/** The skill folders Relay's helper may sit in (Mythra Work checks the same three). */
export function standardSkillRoots(env: RelayEnv): {
  claudeUser: string;
  codexHome: string;
  agentsUser: string;
} {
  return {
    claudeUser: join(env.home, ".claude", "skills"),
    codexHome: join(codexHomeDir(env), "skills"),
    agentsUser: join(env.home, ".agents", "skills"),
  };
}
