// Child environments are built from scratch: only allow-listed variables pass, then every known
// credential, host-session and loader-injection variable is removed even if an allow entry would
// admit it, and finally the caller's explicit additions (e.g. the API key the user chose) go on top.
// quirk: CLAUDE-001, CLAUDE-007, CODEX-031, PLATFORM-023

/** Variables every provider process needs to run. A trailing `*` matches a prefix. */
export const BASE_ENV_ALLOW: readonly string[] = [
  // Windows
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "COMSPEC",
  "PATHEXT",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "PROGRAMDATA",
  "COMMONPROGRAMFILES",
  "COMMONPROGRAMFILES(X86)",
  "COMMONPROGRAMW6432",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "USERDOMAIN",
  "COMPUTERNAME",
  "PUBLIC",
  "ALLUSERSPROFILE",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  // Both
  "PATH",
  "HOME",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "LANG",
  "LANGUAGE",
  "LC_*",
  // Unix
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "COLORTERM",
  "XDG_*",
  "SSH_AUTH_SOCK",
  // Proxies the user's network needs
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

/** Credentials and billing/endpoint switches that silently change who pays (CLAUDE-001, CODEX-031). */
export const CREDENTIAL_ENV: readonly string[] = [
  "ANTHROPIC_*",
  "CLAUDE_CODE_USE_*",
  "CLAUDE_CODE_OAUTH_*",
  "CLAUDE_CODE_API_KEY*",
  "CLAUDE_CODE_SKIP_*_AUTH",
  "*_FILE_DESCRIPTOR",
  "AWS_*",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "CLOUD_ML_REGION",
  "VERTEX_REGION_*",
  "AZURE_*",
  "OPENAI_*",
  "CODEX_API_KEY",
  "OPENROUTER_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "MYTHRA_*",
];

/** A parent Claude Code session's variables, which would make ours join it (CLAUDE-007). */
export const HOST_SESSION_ENV: readonly string[] = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_*",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "ELECTRON_RUN_AS_NODE",
];

/** Loader and package-manager injection that can run project code (PLATFORM-023). */
export const INJECTION_ENV: readonly string[] = [
  "NODE_OPTIONS",
  "NODE_PATH",
  "NPM_CONFIG_*",
  "GOFLAGS",
  "GOPRIVATE",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_*",
];

export const SCRUBBED_ENV: readonly string[] = [
  ...CREDENTIAL_ENV,
  ...HOST_SESSION_ENV,
  ...INJECTION_ENV,
];

export interface BuildEnvOptions {
  /** The environment to pick from, normally the engine's own `process.env`. */
  parent: Readonly<Record<string, string | undefined>>;
  /** Provider-specific additions to the allow-list, e.g. `CODEX_HOME`, `CLAUDE_CONFIG_DIR`. */
  allow?: readonly string[];
  /**
   * Set last and never scrubbed: values the engine chose on purpose, such as the API key from the
   * OS keychain under API-key billing, or the PATH from `guiPath`.
   */
  set?: Readonly<Record<string, string>>;
  /** Variable names compare case-insensitively on Windows. */
  platform?: NodeJS.Platform;
}

export function buildProviderEnv(options: BuildEnvOptions): Record<string, string> {
  const fold = foldFor(options.platform ?? process.platform);
  const allow = compile([...BASE_ENV_ALLOW, ...(options.allow ?? [])]);
  const scrub = compile(SCRUBBED_ENV);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.parent)) {
    if (value === undefined) continue;
    if (allow(name) && !scrub(name)) out[name] = value;
  }
  for (const [name, value] of Object.entries(options.set ?? {})) {
    for (const existing of Object.keys(out))
      if (fold(existing) === fold(name)) delete out[existing];
    out[name] = value;
  }
  return out;
}

/**
 * The credential overrides present in an environment, for the Settings warning (CLAUDE-001:
 * "Settings shows a warning when any override is present in Mythra's own environment").
 */
export function credentialOverrides(env: Readonly<Record<string, string | undefined>>): string[] {
  const match = compile(CREDENTIAL_ENV);
  return Object.keys(env)
    .filter((k) => env[k] !== undefined && match(k))
    .sort();
}

function foldFor(platform: NodeJS.Platform): (s: string) => string {
  return platform === "win32" ? (s) => s.toUpperCase() : (s) => s;
}

/**
 * Patterns are upper-case names and match case-insensitively on every platform: scrubbing
 * `npm_config_x` or `anthropic_api_key` on Unix matters more than precision.
 */
function compile(patterns: readonly string[]): (name: string) => boolean {
  const exact = new Set<string>();
  const globs: RegExp[] = [];
  for (const p of patterns) {
    if (!p.includes("*")) exact.add(p);
    else {
      const body = p.split("*").map(escapeRegExp).join(".*");
      globs.push(new RegExp(`^${body}$`));
    }
  }
  return (name) => {
    const upper = name.toUpperCase();
    return exact.has(upper) || globs.some((g) => g.test(upper));
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
