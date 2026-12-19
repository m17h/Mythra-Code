// Where Codex keeps its sign-in and config. Shared mode (the default, decision D1) runs with the
// user's own CODEX_HOME and never writes to it. Isolated mode gives Codex a private home under
// Mythra's data dir, which Mythra may configure and sign in with an API key.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { ProviderError } from "@mythra/provider-kit";
import type { CodexBilling, CodexMode } from "./account.ts";

/**
 * Variables that silently change who pays or where requests go, and that every command the agent
 * runs would also see. Removed unless the user chose API-key billing in Isolated mode, where the
 * engine sets the key itself. quirk: CODEX-031
 */
export const CODEX_BILLING_ENV = [
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "OPENAI_ACCESS_TOKEN",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
];

/** Codex rejects a literal `~` in CODEX_HOME. quirk: CODEX-047 */
export function expandHome(path: string, homeDir: string): string {
  if (path === "~") return homeDir;
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homeDir, path.slice(2));
  return isAbsolute(path) ? path : resolve(path);
}

export interface ChildEnvOptions {
  mode: CodexMode;
  billing: CodexBilling;
  homeDir: string;
  /** Isolated mode's private home. */
  isolatedHome?: string;
  /** Isolated API-key billing: the key the user chose, from the OS keychain. */
  apiKey?: string;
}

/** The app-server's environment, built from the engine's already-scrubbed child env. */
export function codexChildEnv(
  base: Readonly<Record<string, string>>,
  o: ChildEnvOptions,
): Record<string, string> {
  const fold = (k: string) => k.toUpperCase();
  const strip = new Set([...CODEX_BILLING_ENV, "CODEX_HOME"].map(fold));
  const env: Record<string, string> = {};
  let sharedHome: string | undefined;
  for (const [k, v] of Object.entries(base)) {
    if (fold(k) === "CODEX_HOME") sharedHome = v;
    if (!strip.has(fold(k))) env[k] = v;
  }
  if (o.mode === "shared") {
    // The user's own home, as their terminal Codex sees it.
    if (sharedHome) env.CODEX_HOME = expandHome(sharedHome, o.homeDir);
    return env;
  }
  if (!o.isolatedHome) throw new ProviderError("protocol", "Isolated mode needs its private home");
  env.CODEX_HOME = expandHome(o.isolatedHome, o.homeDir);
  if (o.billing === "apiKey") {
    if (!o.apiKey) throw new ProviderError("signedOut", "API-key billing needs a key");
    env.CODEX_API_KEY = o.apiKey;
  }
  return env;
}

/** The CODEX_HOME a profile runs with, for the runtime's compatibility key. */
export function effectiveHome(env: Readonly<Record<string, string>>, homeDir: string): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "CODEX_HOME");
  return key ? (env[key] as string) : join(homeDir, ".codex");
}

type Managed = { table: string | null; key: string; value: string };

/**
 * The keys Mythra owns in an Isolated home's config.toml. On Windows the ChatGPT token bundle
 * doesn't fit one Credential Manager entry, so encrypted local storage is forced on every start
 * (a stale profile can turn it off). Unstable-feature warnings are silenced only here, never in the
 * user's own home. quirk: CODEX-004, CODEX-026
 */
export function managedIsolatedKeys(platform: NodeJS.Platform): Managed[] {
  const keys: Managed[] = [
    { table: null, key: "suppress_unstable_features_warning", value: "true" },
  ];
  if (platform === "win32")
    keys.push({ table: "features", key: "secret_auth_storage", value: "true" });
  return keys;
}

/**
 * Sets managed keys in TOML text line by line, keeping every other line and comment as written.
 * Never a parse-and-reserialise, which would drop the user's comments. quirk: CODEX-005
 */
export function reconcileConfigToml(text: string, managed: readonly Managed[]): string {
  const lines = text === "" ? [] : text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const tableOf: (string | null)[] = [];
  let table: string | null = null;
  for (const line of lines) {
    const h = line.match(/^\s*\[([^[\]]+)\]\s*(?:#.*)?$/);
    if (h?.[1]) table = h[1].trim();
    tableOf.push(table);
  }
  for (const m of managed) {
    const keyRe = new RegExp(`^\\s*${m.key.replace(/[.]/g, "\\.")}\\s*=`);
    const at = lines.findIndex((l, i) => tableOf[i] === m.table && keyRe.test(l));
    const line = `${m.key} = ${m.value}`;
    if (at >= 0) {
      lines[at] = line;
      continue;
    }
    if (m.table === null) {
      const firstTable = tableOf.findIndex((t) => t !== null);
      const insertAt = firstTable === -1 ? lines.length : firstTable;
      lines.splice(insertAt, 0, line);
      tableOf.splice(insertAt, 0, null);
      continue;
    }
    const header = lines.findIndex((l, i) => tableOf[i] === m.table && /^\s*\[/.test(l));
    if (header >= 0) {
      lines.splice(header + 1, 0, line);
      tableOf.splice(header + 1, 0, m.table);
    } else {
      lines.push("", `[${m.table}]`, line);
      tableOf.push(null, m.table, m.table);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Creates or updates the Isolated home. Never called in shared mode. */
export function prepareIsolatedHome(dir: string, platform: NodeJS.Platform): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "config.toml");
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const after = reconcileConfigToml(before, managedIsolatedKeys(platform));
  if (after !== before) writeFileSync(file, after);
}

/**
 * A cheap stamp of the user's config.toml. Codex itself adds `[projects.'<cwd>'] trust_level =
 * "trusted"` there when a turn runs a command in a folder it hasn't seen, so shared mode checks
 * the stamp around each turn and says so when Codex changed the file. Mythra never writes it.
 * quirk: CODEX-048
 */
export function configStamp(codexHome: string): string {
  if (codexHome === "") return "unknown";
  try {
    const s = statSync(join(codexHome, "config.toml"));
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "missing";
  }
}
