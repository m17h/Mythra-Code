// Reads Agent Relay's own files: `settings.json` and `state.json` in its config folder, and the
// library's `library.json`. Ported from Mythra Work's `uninstall/agent_relay.rs`; field meanings
// come from Agent Relay's docs/ARCHITECTURE.md (sections 3, 4, 5.2a and 5.3a).
// Nothing here caches: every call reads the files again, so a moved folder is picked up at once.
import { isAbsolute, join } from "node:path";
import { type RelayEnv, relayConfigDir } from "./env.ts";
import { asRecord, asString, expandTilde, readJson } from "./fsutil.ts";

export type FileStatus = "missing" | "unreadable" | "ok";
export type Invocation = "auto" | "manual";
/** `builtin`: by-name skills stay linked and the agents' own switch hides them.
 *  `instructions`: by-name skills are not linked; Relay's instructions block says where they are. */
export type ManualMode = "builtin" | "instructions";

export interface RelayAgentSettings {
  /** Relay's agent id (`claude`, `codex`). */
  id: string;
  enabled: boolean;
  /** Where Relay links this agent's skills (absolute), e.g. `~/.agents/skills` for Codex. */
  skillsDir: string | null;
  /** The agent's global instruction file Relay mirrors, e.g. `~/.codex/AGENTS.md`. */
  globalFilePath: string | null;
}

export interface LinkRecord {
  /** `<agent>/<skillId>` */
  key: string;
  agent: string;
  skillId: string;
  target: string;
  /** `symlink`, `junction` or `link` for links; `copy` for a real folder Relay keeps in step. */
  mode: string;
}

export interface RelayConfig {
  configDir: string;
  settingsFile: FileStatus;
  /** Absolute library folder, or null when settings are missing, unreadable or relative. */
  libraryPath: string | null;
  /** `link` (symlink / junction) or `copy`. */
  linkMode: string | null;
  agents: RelayAgentSettings[];
  gitSync: { enabled: boolean; remote: boolean };
  stateFile: FileStatus;
  machineId: string | null;
  linkRegistry: LinkRecord[];
  peers: { id: string; name: string; lastSync: string | null }[];
  /** Agents whose global file got Relay's skills block from this machine (state.json). */
  instructionsBlockAgents: string[];
}

export interface LibraryManifestEntry {
  /** Agents the skill goes to; null when library.json doesn't list it (Relay's default: all). */
  agents: string[] | null;
  machines: "all" | string[];
  /** Per-skill override; null follows `options.defaultInvocation`. */
  invocation: Invocation | null;
}

export interface LibraryOptions {
  defaultInvocation: Invocation;
  manualMode: ManualMode;
  /** Relay keeps a managed skills block in each agent's global file. */
  instructionsBlock: boolean;
}

export interface RelayLibrary {
  path: string;
  status: "missing" | "unreadable" | "invalid" | "ok";
  reason: string | null;
  version: number | null;
  options: LibraryOptions;
  skills: Map<string, LibraryManifestEntry>;
}

const DEFAULT_OPTIONS: LibraryOptions = {
  defaultInvocation: "auto",
  manualMode: "builtin",
  instructionsBlock: false,
};

function absPath(v: unknown, home: string): string | null {
  const s = asString(v);
  if (!s?.trim()) return null;
  const p = expandTilde(s, home);
  return isAbsolute(p) ? p : null;
}

export async function readRelayConfig(env: RelayEnv): Promise<RelayConfig> {
  const configDir = relayConfigDir(env);
  const cfg: RelayConfig = {
    configDir,
    settingsFile: "missing",
    libraryPath: null,
    linkMode: null,
    agents: [],
    gitSync: { enabled: false, remote: false },
    stateFile: "missing",
    machineId: null,
    linkRegistry: [],
    peers: [],
    instructionsBlockAgents: [],
  };
  const settings = await readJson(join(configDir, "settings.json"));
  cfg.settingsFile =
    settings.status === "ok" && !asRecord(settings.value) ? "unreadable" : settings.status;
  const s = settings.status === "ok" ? asRecord(settings.value) : null;
  if (s) {
    cfg.libraryPath = absPath(s.libraryPath, env.home);
    cfg.linkMode = asString(s.linkMode);
    for (const [id, raw] of Object.entries(asRecord(s.agents) ?? {})) {
      const a = asRecord(raw);
      if (!a) continue;
      cfg.agents.push({
        id,
        enabled: a.enabled !== false,
        skillsDir: absPath(a.skillsDir, env.home),
        globalFilePath: absPath(a.globalFilePath, env.home),
      });
    }
    const git = asRecord(asRecord(s.sync)?.git);
    cfg.gitSync.enabled = git?.enabled === true;
    cfg.gitSync.remote = cfg.gitSync.enabled && !!asString(git?.remoteUrl)?.trim();
  }

  const state = await readJson(join(configDir, "state.json"));
  cfg.stateFile = state.status;
  const st = state.status === "ok" ? asRecord(state.value) : null;
  if (state.status === "ok" && !st) cfg.stateFile = "unreadable";
  if (st) {
    cfg.machineId = asString(st.machineId);
    for (const [key, raw] of Object.entries(asRecord(st.linkRegistry) ?? {})) {
      const rec = asRecord(raw);
      const target = absPath(rec?.target, env.home);
      const slash = key.indexOf("/");
      if (!rec || !target || slash <= 0) continue;
      cfg.linkRegistry.push({
        key,
        agent: key.slice(0, slash),
        skillId: key.slice(slash + 1),
        target,
        mode: asString(rec.mode) ?? "",
      });
    }
    if (Array.isArray(st.peers)) {
      for (const raw of st.peers) {
        const p = asRecord(raw);
        if (!p) continue;
        cfg.peers.push({
          id: asString(p.id) ?? "",
          name: asString(p.name) ?? "",
          lastSync: asString(p.lastSync),
        });
      }
    }
    if (Array.isArray(st.instructionsBlock)) {
      cfg.instructionsBlockAgents = st.instructionsBlock.filter((x) => typeof x === "string");
    }
  }
  return cfg;
}

function readInvocation(v: unknown): Invocation | null {
  return v === "auto" || v === "manual" ? v : null;
}

/** Validates `library.json` (version 1 or 2). A library that fails is reported, never repaired. */
export async function readRelayLibrary(path: string): Promise<RelayLibrary> {
  const lib: RelayLibrary = {
    path,
    status: "missing",
    reason: null,
    version: null,
    options: { ...DEFAULT_OPTIONS },
    skills: new Map(),
  };
  const read = await readJson(join(path, "library.json"));
  if (read.status !== "ok") {
    lib.status = read.status;
    lib.reason = read.status === "missing" ? "library.json is missing" : read.error;
    return lib;
  }
  const root = asRecord(read.value);
  const version = root?.version;
  if (!root || (version !== 1 && version !== 2)) {
    lib.status = "invalid";
    lib.reason = "library.json has no supported version";
    return lib;
  }
  const skills = asRecord(root.skills);
  if (!skills) {
    lib.status = "invalid";
    lib.reason = "library.json has no skills object";
    return lib;
  }
  lib.version = version;
  const opts = asRecord(root.options);
  if (opts) {
    lib.options.defaultInvocation = readInvocation(opts.defaultInvocation) ?? "auto";
    lib.options.manualMode = opts.manualMode === "instructions" ? "instructions" : "builtin";
    lib.options.instructionsBlock = opts.instructionsBlock === true;
  }
  for (const [id, raw] of Object.entries(skills)) {
    const e = asRecord(raw) ?? {};
    const agents = Array.isArray(e.agents)
      ? e.agents.filter((x): x is string => typeof x === "string")
      : null;
    const machines = Array.isArray(e.machines)
      ? e.machines.filter((x): x is string => typeof x === "string")
      : "all";
    lib.skills.set(id, { agents, machines, invocation: readInvocation(e.invocation) });
  }
  lib.status = "ok";
  return lib;
}

/** The skill's effective invocation per library.json. */
export function libraryInvocation(lib: RelayLibrary, id: string): Invocation {
  return lib.skills.get(id)?.invocation ?? lib.options.defaultInvocation;
}

/** Whether library.json sends skill `id` to `agent` on this machine. */
export function libraryTargets(
  lib: RelayLibrary,
  id: string,
  agent: string,
  machineId: string | null,
): boolean {
  const e = lib.skills.get(id);
  if (e?.agents && !e.agents.includes(agent)) return false;
  const machines = e?.machines ?? "all";
  return machines === "all" || (machineId !== null && machines.includes(machineId));
}

/** A Relay agent's settings by id (Relay's agent ids match Mythra's provider ids). */
export function relayAgent(cfg: RelayConfig, id: string): RelayAgentSettings | null {
  return cfg.agents.find((a) => a.id === id) ?? null;
}

/** The fields whose change makes Mythra re-point agents. Compared by `relaySettingsChanges`. */
export function relayPathsKey(cfg: RelayConfig): Record<string, string> {
  const out: Record<string, string> = { libraryPath: cfg.libraryPath ?? "" };
  for (const a of cfg.agents) {
    out[`agents.${a.id}.enabled`] = String(a.enabled);
    out[`agents.${a.id}.skillsDir`] = a.skillsDir ?? "";
    out[`agents.${a.id}.globalFilePath`] = a.globalFilePath ?? "";
  }
  return out;
}

/** Names of the changed fields, e.g. `["libraryPath", "agents.codex.skillsDir"]`. */
export function relaySettingsChanges(prev: RelayConfig | null, next: RelayConfig): string[] {
  const a = prev ? relayPathsKey(prev) : {};
  const b = relayPathsKey(next);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => a[k] !== b[k]).sort();
}
