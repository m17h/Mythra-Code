// Mythra's own Cursor folders. Cursor writes the model a session picks (and "Allow always"
// answers) into its config folder, so Mythra never runs it on the user's: every process gets
// `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` inside Mythra's Cursor home, and the config folder gets
// a fresh copy of the user's `cli-config.json` before each start (their allowlist, privacy and
// account details). The user's own files are only ever read. The saved sign-in stays where the CLI
// keeps it, because ACP has to find it there.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { AuthSource } from "@mythra/protocol";
import { envValue } from "@mythra/provider-kit";
import { isObject, type JsonObject, str } from "./wire.ts";

/** Larger than any real `cli-config.json` (the user's is about 5 KB); bigger ones aren't copied. */
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_AUTH_BYTES = 4 * 1024 * 1024;

export interface CursorHome {
  root: string;
  /** `CURSOR_CONFIG_DIR`: the settings copy, and Cursor's session stores (`acp-sessions`). */
  config: string;
  /** `CURSOR_DATA_DIR`: Cursor's per-project files. */
  data: string;
  /** An empty folder the catalog process starts in, so no project's rules load. */
  catalog: string;
}

type Env = Readonly<Record<string, string | undefined>>;

const lookup = (env: Env, name: string) => envValue(env, name)?.trim() || undefined;
const pathFor = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

export function cursorHome(root: string, platform: NodeJS.Platform): CursorHome {
  const p = pathFor(platform);
  return {
    root,
    config: p.join(root, "config"),
    data: p.join(root, "data"),
    catalog: p.join(root, "catalog"),
  };
}

/** The user's own Cursor config folder, resolved the way the CLI resolves it. */
export function userConfigDir(env: Env, platform: NodeJS.Platform, homeDir: string): string {
  const p = pathFor(platform);
  const own = lookup(env, "CURSOR_CONFIG_DIR");
  if (own) return own;
  const xdg = lookup(env, "XDG_CONFIG_HOME");
  return xdg ? p.join(xdg, "cursor") : p.join(homeDir, ".cursor");
}

/**
 * The file the CLI keeps the saved sign-in in. On macOS it's in the login keychain (keychain.ts); there the
 * file is only used when `AGENT_CLI_CREDENTIAL_STORE=file` is set, which Mythra never passes on.
 */
export function authFilePath(env: Env, platform: NodeJS.Platform, homeDir: string): string {
  if (platform === "win32") {
    const appData = lookup(env, "APPDATA") ?? win32.join(homeDir, "AppData", "Roaming");
    return win32.join(appData, "Cursor", "auth.json");
  }
  if (platform === "darwin") return posix.join(homeDir, ".cursor", "auth.json");
  return posix.join(
    lookup(env, "XDG_CONFIG_HOME") ?? posix.join(homeDir, ".config"),
    "cursor",
    "auth.json",
  );
}

/**
 * True when the saved sign-in holds an API key. ACP's start-up check then deletes the user's whole
 * saved sign-in, so Mythra must not start Cursor. Only the key's presence is checked; nothing from
 * the file is kept or shown. A file too large to check counts as holding one.
 * quirk: CURSOR-004
 */
export function hasStoredApiKey(authFile: string): boolean {
  let text: string;
  try {
    if (statSync(authFile).size > MAX_AUTH_BYTES) return true;
    text = readFileSync(authFile, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) && typeof parsed.apiKey === "string" && parsed.apiKey !== "";
  } catch {
    return false;
  }
}

/** The user's `cli-config.json` as an object, or null when it's missing, too big or not JSON. */
function readUserConfig(userDir: string, platform: NodeJS.Platform): JsonObject | null {
  const file = pathFor(platform).join(userDir, "cli-config.json");
  try {
    if (statSync(file).size > MAX_CONFIG_BYTES) return null;
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The copy Mythra's processes read. Two of the user's settings would let Cursor act without the
 * approvals a Mythra access level promises, so they're pinned: `approvalMode` "allowlist" (not
 * "unrestricted" or "auto-review") and the sandbox off, so every level behaves the same whatever
 * the user chose for their own Cursor. Its first-run question about the sandbox is off with it.
 * quirk: CURSOR-016
 */
function sanitizeConfig(config: JsonObject): JsonObject {
  const sandbox = isObject(config.sandbox) ? config.sandbox : {};
  return {
    ...config,
    approvalMode: "allowlist",
    showSandboxIntro: false,
    sandbox: { ...sandbox, mode: "disabled" },
  };
}

/**
 * Writes a fresh copy of the user's settings into Mythra's config folder before a process starts,
 * replacing whatever an earlier Mythra process saved there (a model choice, "Allow always").
 * Without a readable user config, the old copy is removed and Cursor starts from its defaults,
 * which only asks more often. Returns what the copy holds.
 * quirk: CURSOR-002, CURSOR-008
 */
export function refreshConfigCopy(
  userDir: string,
  home: CursorHome,
  platform: NodeJS.Platform,
): JsonObject | null {
  const p = pathFor(platform);
  for (const dir of [home.config, home.data, home.catalog]) mkdirSync(dir, { recursive: true });
  const target = p.join(home.config, "cli-config.json");
  const user = readUserConfig(userDir, platform);
  if (!user) {
    rmSync(target, { force: true });
    return null;
  }
  const copy = sanitizeConfig(user);
  // Atomic, so a process starting at the same moment never reads half a file.
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(copy, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, target);
  return copy;
}

/**
 * The account a session bills, from the settings copy's `authInfo` (no credentials live there).
 * Mythra only runs Cursor on the user's own sign-in, which bills their Cursor plan.
 */
export function cursorAuth(config: JsonObject | null): AuthSource {
  const info = config && isObject(config.authInfo) ? config.authInfo : {};
  const email = str(info.email);
  const id = str(info.userId) ?? str(info.authId) ?? email ?? "cursor";
  return {
    billing: "subscription",
    label: email ?? str(info.displayName) ?? "Cursor account",
    fingerprint: createHash("sha256").update(`cursor:${id}`).digest("hex").slice(0, 16),
  };
}

/**
 * The child environment: the engine's (already allow-listed) environment without any `CURSOR_*`
 * variable, then Mythra's folders. `CURSOR_API_KEY` would switch the CLI to API-key billing, so it
 * can never pass.
 * quirk: CURSOR-002, CURSOR-004
 */
export function cursorEnv(
  base: Readonly<Record<string, string>>,
  home: CursorHome,
  platform: NodeJS.Platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (!/^CURSOR_/i.test(k)) env[k] = v;
  env.CURSOR_CONFIG_DIR = home.config;
  env.CURSOR_DATA_DIR = home.data;
  env.CURSOR_INVOKED_AS = "cursor-agent";
  env.NO_COLOR = "1";
  // The launcher sets the same compile cache, which makes start-up much faster.
  const local = lookup(base, "LOCALAPPDATA");
  if (platform === "win32" && local) {
    env.NODE_COMPILE_CACHE = win32.join(local, "cursor-compile-cache");
  }
  return env;
}

/** Removes a one-off session's store from Mythra's config folder (ids are Cursor's UUIDs). */
export function removeSessionStore(home: CursorHome, sessionId: string, platform: NodeJS.Platform) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  const dir = pathFor(platform).join(home.config, "acp-sessions", sessionId);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
