// Where 1.x kept its data, and how it compared folders. 1.x was a Tauri app with the identifier
// `com.kiwi.harness`; its database is `openkiwi.sqlite3` in the app data folder, and its chats ran
// in `normal-chats` beside it.
import { homedir } from "node:os";
import { join } from "node:path";

export const V1_IDENTIFIER = "com.kiwi.harness";
export const V1_DB_NAME = "openkiwi.sqlite3";
const V1_CHATS_FOLDER = "normal-chats";

/** 1.x's app data folder on this computer (Tauri's `app_data_dir`). */
export function defaultV1Dir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (platform === "win32") {
    return join(env.APPDATA || join(home, "AppData", "Roaming"), V1_IDENTIFIER);
  }
  if (platform === "darwin") return join(home, "Library", "Application Support", V1_IDENTIFIER);
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), V1_IDENTIFIER);
}

export function v1DbPath(dir: string): string {
  return join(dir, V1_DB_NAME);
}

export function v1ChatsPath(dir: string): string {
  return join(dir, V1_CHATS_FOLDER);
}

/**
 * A folder as 1.x compared it (`threadList.ts` normalizedPath): forward slashes, no trailing
 * slash. Windows and macOS folders also compare without case, as their file systems do.
 */
export function folderKey(path: string, caseless: boolean): string {
  const p = path.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return caseless ? p.toLowerCase() : p;
}
