// Extra Claude sign-ins (M3.38, decisions/0013). Each runs from its own CLAUDE_CONFIG_DIR, never
// HOME, so the system keychain paths stay where they are. The user's `~/.claude` is the first
// account and is only ever read: its settings and global instructions are copied in when they
// change there, and the folders the user writes for every session (skills, agents, commands,
// output styles) are linked read-only. The sign-in itself (`.credentials.json`, `.claude.json`),
// any credential in the settings, and the account's sessions (`projects/`) are never shared.
// Plugins aren't linked either: Claude Code updates them itself, and that would write the user's
// folder.
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  type AccountSupport,
  credentialOverrides,
  filesUnder,
  shareFiles,
  shareFolder,
} from "@mythra/provider-kit";

/** Copied from the user's folder whenever they change there. */
export const CLAUDE_SHARED_FILES = ["settings.json", "CLAUDE.md"] as const;
/** Linked to the user's folder. */
export const CLAUDE_SHARED_FOLDERS = ["skills", "agents", "commands", "output-styles"] as const;

/** Settings that sign in or choose who pays: an account's copy never has them. */
const SIGN_IN_SETTINGS = [
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "forceLoginMethod",
  "forceLoginOrgUUID",
] as const;

/**
 * The account's copy of the user's settings, without anything that signs in or pays: a key or a
 * token in `env`, an `apiKeyHelper`, a forced login. Settings load in every session and beat the
 * process env, so a key there would bill every account. A copy that won't parse is removed rather
 * than kept with a credential in it. quirk: CLAUDE-003
 */
export function withoutCredentials(file: string): void {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    rmSync(file, { force: true });
    return;
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    rmSync(file, { force: true });
    return;
  }
  const settings = { ...(doc as Record<string, unknown>) };
  for (const key of SIGN_IN_SETTINGS) delete settings[key];
  const env = settings.env;
  if (typeof env === "object" && env !== null && !Array.isArray(env)) {
    const kept = { ...(env as Record<string, string | undefined>) };
    for (const key of credentialOverrides(kept)) delete kept[key];
    settings.env = kept;
  }
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/** A session id as Claude Code names its transcript (Mythra picks UUIDs, CLAUDE-041). */
const SESSION_ID = /^[0-9A-Za-z][0-9A-Za-z-]{0,99}$/;

export const claudeAccounts: AccountSupport = {
  homeEnv: "CLAUDE_CONFIG_DIR",

  mainHome(env, homeDir) {
    const set = env.CLAUDE_CONFIG_DIR?.trim();
    if (!set) return join(homeDir, ".claude");
    if (set === "~") return homeDir;
    if (set.startsWith("~/") || set.startsWith("~\\")) return join(homeDir, set.slice(2));
    return isAbsolute(set) ? set : resolve(set);
  },

  prepare(home, mainHome) {
    mkdirSync(home, { recursive: true });
    const copied = shareFiles(mainHome, home, CLAUDE_SHARED_FILES);
    if (copied.includes("settings.json")) withoutCredentials(join(home, "settings.json"));
    for (const name of CLAUDE_SHARED_FOLDERS) shareFolder(join(mainHome, name), join(home, name));
  },

  // The provider's own subscription sign-in (claude.ai): never `--console`, which bills a key. No
  // settings file is read while it runs, so none can force another login or inject a credential.
  // The folder is the account's own (CLAUDE_CONFIG_DIR); HOME stays the user's.
  // quirk: CLAUDE-008, CLAUDE-009
  signIn: (binaryPath) => ({
    file: binaryPath,
    args: ["--setting-sources", "", "auth", "login", "--claudeai"],
  }),

  /**
   * Claude Code keeps a conversation in one transcript, `projects/<folder>/<session>.jsonl`, named
   * after the working folder, and resumes it from there; its own `/login` keeps a conversation
   * across sign-ins the same way. So moving a session is copying its transcript (and its own
   * folder of sub-agent transcripts and saved tool output) to the same place in the other
   * account's folder. A copy already there is replaced: the source ran last.
   */
  carry(sessionId, fromHome, toHome) {
    if (!SESSION_ID.test(sessionId)) return false;
    const projects = join(fromHome, "projects");
    for (const folder of listDirs(projects)) {
      const transcript = join(projects, folder, `${sessionId}.jsonl`);
      if (!isFile(transcript)) continue;
      const dest = join(toHome, "projects", folder);
      mkdirSync(dest, { recursive: true });
      copyFileSync(transcript, join(dest, `${sessionId}.jsonl`));
      const own = join(projects, folder, sessionId);
      for (const rel of filesUnder(own)) {
        const to = join(dest, sessionId, ...rel.split("/"));
        mkdirSync(join(to, ".."), { recursive: true });
        copyFileSync(join(own, ...rel.split("/")), to);
      }
      return true;
    }
    return false;
  },
};

/** The email Claude Code's own account info gives, for the user to see. */
export function accountEmail(account: unknown): string | undefined {
  const email = (account as { email?: unknown } | null | undefined)?.email;
  return typeof email === "string" && email.includes("@") ? email : undefined;
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
