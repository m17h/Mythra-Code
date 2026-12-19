// Agent Relay detection. Each fact is reported on its own: a helper marker proves neither setup
// nor freshness, and "configured" says nothing about whether any skills are deployed.
import { join } from "node:path";
import {
  type LibraryOptions,
  type RelayConfig,
  type RelayLibrary,
  readRelayConfig,
  readRelayLibrary,
  relayAgent,
} from "./config.ts";
import { defaultRelayEnv, type RelayEnv, standardSkillRoots } from "./env.ts";
import {
  asRecord,
  asString,
  isFile,
  isWithin,
  readJson,
  samePath,
  tryLstat,
  tryRealpath,
  tryStat,
} from "./fsutil.ts";
import { scanLibrary } from "./scan.ts";

export const BUILTIN_SKILL = "agent-relay";
export const BUILTIN_MARKER = ".agent-relay-builtin";

export interface HelperRoot {
  root: string;
  /** Relay agents whose `skillsDir` is this folder. */
  agents: string[];
  /** A real `agent-relay` folder with Relay's marker file. */
  present: boolean;
  /** `scripts/relay.ps1` and `scripts/relay.sh`, when present. */
  scripts: { ps1: string | null; sh: string | null };
}

export type DeploymentStatus =
  | "linked" // a link or junction into the library
  | "copied" // a real folder Relay keeps in step (`linkMode: copy`)
  | "missing" // recorded, but nothing is there
  | "repointed" // recorded link now points outside the library
  | "replaced" // recorded link is now a real folder
  | "rejected"; // the record doesn't match `<skillsDir>/<skillId>`: never trusted

export interface DeployedSkill {
  agent: string;
  skillId: string;
  path: string;
  mode: string;
  status: DeploymentStatus;
}

export interface RelayDetection {
  configured: {
    ok: boolean;
    settingsFile: RelayConfig["settingsFile"];
    configDir: string;
    settings: RelayConfig | null;
  };
  helper: { present: boolean; roots: HelperRoot[] };
  library: {
    path: string | null;
    valid: boolean;
    status: RelayLibrary["status"] | "not-configured";
    reason: string | null;
    skillCount: number;
    options: LibraryOptions | null;
  };
  deployedSkills: DeployedSkill[];
  lastKnownSync: {
    /** Latest evidence of a completed sync (git fetch or a direct peer sync), ISO time. */
    at: string | null;
    gitFetchAt: string | null;
    peerSyncAt: string | null;
    /** When Relay last ran on this machine; not proof of a sync. */
    appSeenAt: string | null;
    gitSync: boolean;
    peers: number;
  };
}

function safeSkillId(id: string): boolean {
  return id !== "" && id !== "." && id !== ".." && !/[\\/]/.test(id);
}

export async function helperRoots(env: RelayEnv, cfg: RelayConfig): Promise<HelperRoot[]> {
  const std = standardSkillRoots(env);
  const dirs: { root: string; agents: string[] }[] = [];
  const add = (root: string, agent: string | null) => {
    let d = dirs.find((x) => samePath(x.root, root));
    if (!d) {
      d = { root, agents: [] };
      dirs.push(d);
    }
    if (agent && !d.agents.includes(agent)) d.agents.push(agent);
  };
  for (const a of cfg.agents) if (a.skillsDir) add(a.skillsDir, a.id);
  for (const r of [std.claudeUser, std.agentsUser, std.codexHome]) add(r, null);
  const out: HelperRoot[] = [];
  for (const d of dirs) {
    const dir = join(d.root, BUILTIN_SKILL);
    const lst = await tryLstat(dir);
    const present =
      !!lst &&
      lst.isDirectory() &&
      !lst.isSymbolicLink() &&
      (await isFile(join(dir, BUILTIN_MARKER)));
    const ps1 = join(dir, "scripts", "relay.ps1");
    const sh = join(dir, "scripts", "relay.sh");
    out.push({
      root: d.root,
      agents: d.agents,
      present,
      scripts: {
        ps1: present && (await isFile(ps1)) ? ps1 : null,
        sh: present && (await isFile(sh)) ? sh : null,
      },
    });
  }
  return out;
}

export async function checkDeployments(
  cfg: RelayConfig,
  libraryReal: string | null,
): Promise<DeployedSkill[]> {
  const out: DeployedSkill[] = [];
  for (const rec of cfg.linkRegistry) {
    const base = { agent: rec.agent, skillId: rec.skillId, path: rec.target, mode: rec.mode };
    const dir = relayAgent(cfg, rec.agent)?.skillsDir;
    if (!dir || !safeSkillId(rec.skillId) || !samePath(rec.target, join(dir, rec.skillId))) {
      out.push({ ...base, status: "rejected" });
      continue;
    }
    const lst = await tryLstat(rec.target);
    let status: DeploymentStatus;
    if (!lst) status = "missing";
    else if (rec.mode === "copy") {
      status = lst.isDirectory() && !lst.isSymbolicLink() ? "copied" : "replaced";
    } else if (!lst.isSymbolicLink()) status = "replaced";
    else {
      const real = await tryRealpath(rec.target);
      if (!real) status = "missing";
      else status = libraryReal && isWithin(real, libraryReal) ? "linked" : "repointed";
    }
    out.push({ ...base, status });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function latest(...isos: (string | null)[]): string | null {
  let best: string | null = null;
  for (const s of isos) {
    if (s && !Number.isNaN(Date.parse(s)) && (!best || Date.parse(s) > Date.parse(best))) best = s;
  }
  return best;
}

async function lastKnownSync(
  cfg: RelayConfig,
  libraryPath: string | null,
): Promise<RelayDetection["lastKnownSync"]> {
  const fetch = libraryPath ? await tryStat(join(libraryPath, ".git", "FETCH_HEAD")) : null;
  const gitFetchAt = fetch ? fetch.mtime.toISOString() : null;
  const peerSyncAt = latest(...cfg.peers.map((p) => p.lastSync));
  let appSeenAt: string | null = null;
  if (libraryPath && cfg.machineId && safeSkillId(cfg.machineId)) {
    const m = await readJson(join(libraryPath, "machines", cfg.machineId, "machine.json"));
    if (m.status === "ok") appSeenAt = asString(asRecord(m.value)?.lastSeen);
  }
  return {
    at: latest(gitFetchAt, peerSyncAt),
    gitFetchAt,
    peerSyncAt,
    appSeenAt,
    gitSync: cfg.gitSync.remote,
    peers: cfg.peers.length,
  };
}

export async function detectRelay(opts: { env?: RelayEnv } = {}): Promise<RelayDetection> {
  const env = opts.env ?? defaultRelayEnv();
  const cfg = await readRelayConfig(env);
  const lib = cfg.libraryPath ? await readRelayLibrary(cfg.libraryPath) : null;
  const libraryReal = cfg.libraryPath ? await tryRealpath(cfg.libraryPath) : null;
  const skillCount =
    lib?.status === "ok" ? (await scanLibrary(join(lib.path, "skills"))).skills.length : 0;
  const roots = await helperRoots(env, cfg);
  return {
    configured: {
      ok: cfg.settingsFile === "ok" && cfg.libraryPath !== null,
      settingsFile: cfg.settingsFile,
      configDir: cfg.configDir,
      settings: cfg.settingsFile === "ok" ? cfg : null,
    },
    helper: { present: roots.some((r) => r.present), roots },
    library: {
      path: cfg.libraryPath,
      valid: lib?.status === "ok",
      status: lib?.status ?? "not-configured",
      reason: lib?.reason ?? null,
      skillCount,
      options: lib?.status === "ok" ? lib.options : null,
    },
    deployedSkills: await checkDeployments(cfg, libraryReal),
    lastKnownSync: await lastKnownSync(cfg, cfg.libraryPath),
  };
}
