// Extra Codex sign-ins (M3.38, decisions/0013). Each runs from its own CODEX_HOME, with its own
// app-server. The user's `~/.codex` is the first account and is only ever read: its config.toml
// (models, MCP servers, sandbox choice), AGENTS.md and command rules are copied in when they change
// there, and their prompts and skills are linked read-only. The sign-in (`auth.json`) and the
// account's sessions, logs, caches and sandbox state are never shared.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AccountSupport,
  filesUnder,
  shareEntries,
  shareFiles,
  shareFolder,
} from "@mythra/provider-kit";
import { expandHome, reconcileConfigToml } from "./home.ts";

/** Copied from the user's folder whenever they change there. */
export const CODEX_SHARED_FILES = ["config.toml", "AGENTS.md"] as const;

export const codexAccounts: AccountSupport = {
  homeEnv: "CODEX_HOME",

  mainHome(env, homeDir) {
    const set = env.CODEX_HOME?.trim();
    return set ? expandHome(set, homeDir) : join(homeDir, ".codex");
  },

  prepare(home, mainHome) {
    mkdirSync(home, { recursive: true });
    shareFiles(mainHome, home, CODEX_SHARED_FILES);
    // Copied, not linked: "always allow" saves a rule there, and an extra account's rules must
    // never reach the user's own. quirk: CODEX-040
    shareFiles(
      mainHome,
      home,
      filesUnder(join(mainHome, "rules")).map((f) => `rules/${f}`),
    );
    shareFolder(join(mainHome, "prompts"), join(home, "prompts"));
    // `.system` is Codex's own, written into each home at start: linking it would write the user's.
    shareEntries(join(mainHome, "skills"), join(home, "skills"), [".system"]);
    // The sign-in is a file in this folder, never a keyring entry that a long ChatGPT token
    // doesn't fit, and never shared with another home. quirk: CODEX-004
    const file = join(home, "config.toml");
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    const after = reconcileConfigToml(before, [
      { table: null, key: "cli_auth_credentials_store", value: '"file"' },
    ]);
    if (after !== before) writeFileSync(file, after);
  },

  // ChatGPT's own browser sign-in. Never `--with-api-key`: a key is the "Who pays" choice.
  signIn: (binaryPath) => ({ file: binaryPath, args: ["login"] }),

  // No `carry`: a rollout resumed in another home needs Codex's unstable `path` resume, and whether
  // OpenAI accepts the encrypted reasoning one ChatGPT account wrote from another is unverified
  // (CODEX-064 leaves it open even between billings). The other account starts from a briefing.
};
