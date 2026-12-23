// The environment of every Claude process (sessions and probes). The engine builds the base from
// scratch with provider-kit's `buildProviderEnv`; this adds Claude's own switches on top and removes
// anything that would change who pays or what the session loads, even if the base let it through.
// quirk: CLAUDE-001, CLAUDE-006, CLAUDE-007, CLAUDE-058, CLAUDE-059, CLAUDE-062, CLAUDE-076
import {
  buildProviderEnv,
  credentialOverrides,
  guiPath,
  HOST_SESSION_ENV,
  pathKey,
} from "@mythra/provider-kit";
import type { ClaudeBilling } from "./billing.ts";

/** Variables Claude reads that Mythra sets itself, or that must not leak in from the user's shell. */
const CLAUDE_SET: Readonly<Record<string, string>> = {
  // claude.ai connectors add ~138k tokens and mail access to every turn.
  // quirk: CLAUDE-006
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  // Probes and sessions must not spawn IDE discovery trees.
  // quirk: CLAUDE-063
  CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
  CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
};

/**
 * Removed whatever the base says: compaction overrides outrank the settings Mythra passes
 * (CLAUDE-051), and inherited sub-agent knobs silently change delegation (CLAUDE-039).
 * quirk: CLAUDE-039
 */
const CLAUDE_UNSET: readonly string[] = [
  "FORCE_CODE_TERMINAL",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
  "DISABLE_COMPACT",
  "DISABLE_AUTO_COMPACT",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  // Set only with a saved key (below): it also changes the permission mode. quirk: CLAUDE-077
  "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB",
];

export interface ClaudeEnvOptions {
  billing: ClaudeBilling;
  platform: NodeJS.Platform;
  /** Only under API-key billing: the key the user saved in Mythra, set as ANTHROPIC_API_KEY. */
  apiKey?: string;
  /** Only this model may answer: a refusal fails the turn instead of moving it to another model. */
  exactModel?: boolean;
}

/**
 * Adds Claude's switches to an already-built child env and strips every credential override. Under
 * API-key billing the one key set back is the one the user saved in Mythra: an ANTHROPIC_API_KEY
 * from the environment is never used, whatever the billing. Idempotent, so the adapter applies it
 * to whatever the engine passed.
 */
export function withClaudeEnv(
  base: Readonly<Record<string, string>>,
  o: ClaudeEnvOptions,
): Record<string, string> {
  const win = o.platform === "win32";
  const fold = (s: string) => (win ? s.toUpperCase() : s);
  const out: Record<string, string> = { ...base };
  const drop = new Set([...credentialOverrides(out), ...CLAUDE_UNSET].map(fold));
  // A parent Claude session's variables would make ours join it.
  // quirk: CLAUDE-007
  const host = (k: string) =>
    HOST_SESSION_ENV.some((p) =>
      p.endsWith("*") ? fold(k).startsWith(fold(p.slice(0, -1))) : fold(k) === fold(p),
    );
  for (const key of Object.keys(out)) if (drop.has(fold(key)) || host(key)) delete out[key];
  const set: Record<string, string> = { ...CLAUDE_SET };
  // Windows searches the cwd before PATH, so a project's git.exe could shadow the real one.
  // quirk: CLAUDE-059
  if (win) set.NoDefaultCurrentDirectoryInExePath = "1";
  if (o.billing === "apiKey" && o.apiKey) {
    set.ANTHROPIC_API_KEY = o.apiKey;
    // The agent's commands, hooks and MCP servers would otherwise inherit the key.
    // quirk: CLAUDE-077
    set.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = "1";
  }
  // A refused model would otherwise be answered by another one, with nothing Mythra could show.
  // quirk: CLAUDE-087
  if (o.exactModel) set.CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK = "1";
  for (const [name, value] of Object.entries(set)) {
    for (const existing of Object.keys(out))
      if (fold(existing) === fold(name)) delete out[existing];
    out[name] = value;
  }
  return out;
}

export interface BuildClaudeEnvOptions extends ClaudeEnvOptions {
  /** The engine's own environment. */
  parent: Readonly<Record<string, string | undefined>>;
  homeDir: string;
  /** Folder of the resolved `claude` binary, so an npm install finds its node. */
  binaryDir?: string;
}

/**
 * The whole child env for a Claude process: allow-listed variables only, a usable PATH for the
 * agent's own tools (CLAUDE-058), and Claude's switches. `CLAUDE_CONFIG_DIR` passes through so a
 * separate profile keeps working (CLAUDE-008); `HOME` is never changed.
 * quirk: CLAUDE-008
 */
export function buildClaudeEnv(o: BuildClaudeEnvOptions): Record<string, string> {
  const key = pathKey(o.parent, o.platform);
  const base = buildProviderEnv({
    parent: o.parent,
    allow: ["CLAUDE_CONFIG_DIR"],
    platform: o.platform,
    set: {
      [key]: guiPath({
        inherited: o.parent[key],
        platform: o.platform,
        env: o.parent,
        homeDir: o.homeDir,
        ...(o.binaryDir ? { binaryDir: o.binaryDir } : {}),
      }),
    },
  });
  return withClaudeEnv(base, o);
}
