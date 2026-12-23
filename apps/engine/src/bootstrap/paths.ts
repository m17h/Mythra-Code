// Where the engine keeps its state, and the name of its singleton lock (0001 §2.6).
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export interface EnginePaths {
  /** The state folder: `~/.mythra/code` by default, or MYTHRA_HOME (dev and beta builds). */
  home: string;
  /**
   * Managed worktrees: beside the state folder (`~/.mythra/code-worktrees`), never inside it. The
   * state folder is user-only (0001 §2.7), and a sandboxed Codex command whose working folder sits
   * below a folder the sandbox account can't read starts in `C:\` instead.
   * quirk: CODEX-056
   */
  worktrees: string;
  /**
   * The empty folder `codex app-server` starts in, beside the state folder like `worktrees`
   * (`~/.mythra/code-codex-server`). Codex treats its own folder as a writable root for
   * `command/exec`, so it is never the profile or a project. quirk: CODEX-057
   */
  codexServer: string;
  /**
   * Chats' private folders, one per chat, beside the state folder like `worktrees`
   * (`~/.mythra/code-chats`) and for the same reason. quirk: CODEX-056
   */
  chats: string;
  /**
   * Mythra's own Cursor folder, beside the state folder (`~/.mythra/code-cursor`): Cursor's
   * settings copy and session stores, so model picks and "allow always" never write the user's
   * Cursor settings, and the empty folder the model catalog is read in.
   * quirk: CURSOR-002, CURSOR-013
   */
  cursorHome: string;
  /**
   * Extra Claude and Codex sign-ins (M3.38), one folder each under `<provider>/<id>`, beside the
   * state folder (`~/.mythra/code-accounts`) so a sandboxed Codex can read its own home.
   * quirk: CODEX-056
   */
  accounts: string;
  /**
   * The copies second opinions read (M4.7), one per review and gone with it, beside the state
   * folder (`~/.mythra/code-reviews`) so a sandboxed Codex can read them. quirk: CODEX-056
   */
  reviews: string;
  /** `engine.json`, readable only by the user (protocol.md §1). */
  engineJson: string;
  logDir: string;
  /** What Node compiled of the engine's own code, for the next start (boot.ts). */
  codeCache: string;
  /** The singleton lock: a named pipe on Windows, a socket file elsewhere. */
  lockAddress: string;
}

/** `MYTHRA_HOME` wins, so dev and beta builds get their own data root (PLAN.md §4). */
export function resolveHome(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const fromEnv = env.MYTHRA_HOME?.trim();
  return fromEnv ? resolve(fromEnv) : join(home, ".mythra", "code");
}

export function enginePaths(
  home: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): EnginePaths {
  return {
    home,
    worktrees: join(dirname(home), `${basename(home)}-worktrees`),
    codexServer: join(dirname(home), `${basename(home)}-codex-server`),
    chats: join(dirname(home), `${basename(home)}-chats`),
    cursorHome: join(dirname(home), `${basename(home)}-cursor`),
    accounts: join(dirname(home), `${basename(home)}-accounts`),
    reviews: join(dirname(home), `${basename(home)}-reviews`),
    engineJson: join(home, "engine.json"),
    logDir: join(home, "logs"),
    codeCache: join(home, "code-cache"),
    lockAddress: lockAddress(home, platform, env),
  };
}

/**
 * One engine per user and profile. Named pipes are machine-global, so the name carries the user and
 * a hash of the profile folder; the socket file lives in the (user-only) profile folder itself.
 */
function lockAddress(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform !== "win32") return join(home, "engine.sock");
  const key = createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16);
  const user = (env.USERNAME ?? "user").replace(/[^A-Za-z0-9_.-]/g, "_");
  return `\\\\.\\pipe\\mythra-engine-${user}-${key}`;
}
