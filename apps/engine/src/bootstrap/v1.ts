// Whether Mythra Code 1.x was used here, for the first-run setup's welcome (screens.md › First run).
// Only looks for its database: 2.0 never opens or changes what 1.x keeps (PLAN.md §4).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Where 1.x (`com.kiwi.harness`) kept its threads and settings. */
export function v1Database(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  const root =
    platform === "win32"
      ? env.APPDATA || join(home, "AppData", "Roaming")
      : platform === "darwin"
        ? join(home, "Library", "Application Support")
        : env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(root, "com.kiwi.harness", "openkiwi.sqlite3");
}

export const hadV1 = (): boolean => existsSync(v1Database());
