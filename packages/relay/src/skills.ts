// Skill discovery: the Relay library, Relay's configured agent folders, the standard roots and a
// checkout's project folders. Skills are deduped by real path (links and junctions followed), and
// Relay copies are folded into their library skill, so each skill is listed once.
// Settings are read again on every call: a folder moved in Relay is picked up at once.
import { basename, join } from "node:path";
import {
  type Invocation,
  libraryInvocation,
  libraryTargets,
  type RelayConfig,
  type RelayLibrary,
  readRelayConfig,
  readRelayLibrary,
  relayAgent,
} from "./config.ts";
import { checkDeployments, type DeploymentStatus } from "./detect.ts";
import {
  defaultRelayEnv,
  PROVIDERS,
  type Provider,
  type RelayEnv,
  standardSkillRoots,
} from "./env.ts";
import { readSkillMeta } from "./frontmatter.ts";
import { tryRealpath } from "./fsutil.ts";
import { samePath } from "./paths.ts";
import { type FoundSkill, type ScanProblem, scanFlatRoot, scanLibrary } from "./scan.ts";

export type SkillRootKind =
  | "claude-project" // <checkout>/.claude/skills
  | "agents-project" // <checkout>/.agents/skills
  | "claude-user" // ~/.claude/skills
  | "codex-home" // $CODEX_HOME/skills
  | "agents-user" // ~/.agents/skills
  | "relay-agent" // a Relay agent's skillsDir that is none of the above
  | "relay-library"; // <libraryPath>/skills

/** The folders each provider scans by itself (Claude Code docs; Codex skills docs). */
const NATIVE_ROOTS: Record<Provider, readonly SkillRootKind[]> = {
  claude: ["claude-user", "claude-project"],
  codex: ["codex-home", "agents-user", "agents-project"],
};
/** What an Isolated session still scans: Claude runs with no setting sources; Codex gets a
 *  private CODEX_HOME but still reads ~/.agents/skills and the repo's folders. */
const ISOLATED_ROOTS: Record<Provider, readonly SkillRootKind[]> = {
  claude: [],
  codex: ["agents-user", "agents-project"],
};

interface SkillRoot {
  kinds: SkillRootKind[];
  path: string;
  real: string | null;
  /** Enabled Relay agents whose `skillsDir` is this folder. */
  relayAgents: string[];
}

interface SkillLocation {
  root: SkillRootKind;
  rootPath: string;
  path: string;
  via: "direct" | "link" | "copy";
}

interface RelayOrigin {
  id: string;
  /** Organising folder in the library ("" = top level). */
  folder: string;
  libraryPath: string;
  invocation: Invocation;
  /** Relay agents library.json sends this skill to on this machine. */
  targets: string[];
  deployment: Record<string, DeploymentStatus | "unrecorded" | "not-deployed">;
}

export interface ResolvedSkill {
  name: string;
  description: string | null;
  /** Real path of the skill folder. */
  path: string;
  skillMd: string;
  sourceRoot: SkillRootKind;
  locations: SkillLocation[];
  invocation: Record<Provider, Invocation>;
  /** The provider loads it from a folder it scans by itself. */
  native: Record<Provider, boolean>;
  /** The user's setup means the provider to see it (its own folder, or Relay sends it there). */
  intended: Record<Provider, boolean>;
  /** Intended, automatic, and not loaded natively: the engine lists it in a skills index. */
  needsInjection: Record<Provider, boolean>;
  relay: RelayOrigin | null;
  /** Real paths of other skills with the same name that a provider would also see. */
  conflicts: string[];
}

export interface ResolveSkillsOptions {
  env?: RelayEnv | undefined;
  checkout?: string | null | undefined;
  isolated?: Partial<Record<Provider, boolean>> | undefined;
}

export interface SkillResolution {
  skills: ResolvedSkill[];
  roots: SkillRoot[];
  problems: ScanProblem[];
  isolated: Record<Provider, boolean>;
  relay: { configured: boolean; libraryPath: string | null; libraryValid: boolean };
}

interface Group {
  realDir: string;
  locations: SkillLocation[];
  lib: { id: string; folder: string } | null;
}

async function buildRoots(
  env: RelayEnv,
  cfg: RelayConfig,
  lib: RelayLibrary | null,
  checkoutReal: string | null,
): Promise<SkillRoot[]> {
  const std = standardSkillRoots(env);
  const wanted: [SkillRootKind, string, string | null][] = [];
  if (checkoutReal) {
    wanted.push(["claude-project", join(checkoutReal, ".claude", "skills"), null]);
    wanted.push(["agents-project", join(checkoutReal, ".agents", "skills"), null]);
  }
  wanted.push(["claude-user", std.claudeUser, null]);
  wanted.push(["codex-home", std.codexHome, null]);
  wanted.push(["agents-user", std.agentsUser, null]);
  for (const a of cfg.agents) {
    if (a.enabled && a.skillsDir) wanted.push(["relay-agent", a.skillsDir, a.id]);
  }
  if (lib?.status === "ok") wanted.push(["relay-library", join(lib.path, "skills"), null]);
  const roots: SkillRoot[] = [];
  for (const [kind, path, agent] of wanted) {
    const real = await tryRealpath(path);
    const same = roots.find((r) => (real && r.real === real) || samePath(r.path, path));
    const root = same ?? { kinds: [], path, real, relayAgents: [] };
    if (!same) roots.push(root);
    if (!(kind === "relay-agent" && same) && !root.kinds.includes(kind)) root.kinds.push(kind);
    if (agent && !root.relayAgents.includes(agent)) root.relayAgents.push(agent);
  }
  return roots;
}

export async function resolveSkills(opts: ResolveSkillsOptions = {}): Promise<SkillResolution> {
  const env = opts.env ?? defaultRelayEnv();
  const isolated = { claude: !!opts.isolated?.claude, codex: !!opts.isolated?.codex };
  const cfg = await readRelayConfig(env);
  const lib = cfg.libraryPath ? await readRelayLibrary(cfg.libraryPath) : null;
  const checkoutReal = opts.checkout ? await tryRealpath(opts.checkout) : null;
  const roots = await buildRoots(env, cfg, lib, checkoutReal);
  const problems: ScanProblem[] = [];
  const groups = new Map<string, Group>();
  const add = (root: SkillRoot, s: FoundSkill, libInfo: Group["lib"]) => {
    let g = groups.get(s.realDir);
    if (!g) {
      g = { realDir: s.realDir, locations: [], lib: null };
      groups.set(s.realDir, g);
    }
    g.lib ??= libInfo;
    const kind = root.kinds[0] ?? "relay-agent";
    g.locations.push({ root: kind, rootPath: root.path, path: s.entryPath, via: s.via });
  };
  for (const root of roots) {
    if (root.kinds.includes("relay-library")) {
      const scan = await scanLibrary(root.path);
      problems.push(...scan.problems);
      for (const s of scan.skills) add(root, s, { id: s.id, folder: s.folder });
    } else {
      const project = root.kinds.some((k) => k.endsWith("-project"));
      const scan = await scanFlatRoot(root.path, project ? checkoutReal : null);
      problems.push(...scan.problems);
      for (const s of scan.skills) add(root, s, null);
    }
  }

  // Relay copies (`linkMode: copy`) are the same skill as their library folder.
  const libraryReal = cfg.libraryPath ? await tryRealpath(cfg.libraryPath) : null;
  const deployments = await checkDeployments(cfg, libraryReal);
  for (const d of deployments) {
    if (d.status === "rejected") {
      problems.push({
        path: d.path,
        kind: "unsafe-registry",
        message: `${d.agent}/${d.skillId} isn't in ${d.agent}'s skills folder`,
      });
    }
    if (d.status !== "copied") continue;
    const copyReal = await tryRealpath(d.path);
    const copy = copyReal ? groups.get(copyReal) : undefined;
    const owner = [...groups.values()].find((g) => g.lib?.id === d.skillId);
    if (!copy || !owner || copy === owner) continue;
    for (const l of copy.locations) owner.locations.push({ ...l, via: "copy" });
    groups.delete(copy.realDir);
  }

  const skills: ResolvedSkill[] = [];
  for (const g of groups.values()) {
    skills.push(await describe(g, roots, cfg, lib, isolated, deployments));
  }
  // Two different skills with one name conflict when a provider would see both. (Relay's helper
  // sits in each agent's folder under the same name; each provider sees only one of them.)
  const sees = (s: ResolvedSkill, p: Provider) => s.intended[p] || s.native[p];
  for (const s of skills) {
    s.conflicts = skills
      .filter((o) => o !== s && o.name.toLowerCase() === s.name.toLowerCase())
      .filter((o) => PROVIDERS.some((p) => sees(s, p) && sees(o, p)))
      .map((o) => o.path);
  }
  skills.sort(
    (a, b) => a.name.localeCompare(b.name, "en-US") || a.path.localeCompare(b.path, "en-US"),
  );
  return {
    skills,
    roots,
    problems,
    isolated,
    relay: {
      configured: cfg.settingsFile === "ok" && cfg.libraryPath !== null,
      libraryPath: cfg.libraryPath,
      libraryValid: lib?.status === "ok",
    },
  };
}

async function describe(
  g: Group,
  roots: SkillRoot[],
  cfg: RelayConfig,
  lib: RelayLibrary | null,
  isolated: Record<Provider, boolean>,
  deployments: Awaited<ReturnType<typeof checkDeployments>>,
): Promise<ResolvedSkill> {
  const meta = await readSkillMeta(g.realDir);
  const rootOf = (l: SkillLocation) => roots.find((r) => r.path === l.rootPath);
  const kindsOf = (l: SkillLocation) => rootOf(l)?.kinds ?? [l.root];
  const has = (kinds: readonly SkillRootKind[]) =>
    g.locations.some((l) => kindsOf(l).some((k) => kinds.includes(k)));

  let relay: RelayOrigin | null = null;
  if (g.lib && lib?.status === "ok") {
    const { id, folder } = g.lib;
    const targets = cfg.agents
      .filter((a) => a.enabled && libraryTargets(lib, id, a.id, cfg.machineId))
      .map((a) => a.id);
    const deployment: RelayOrigin["deployment"] = {};
    for (const a of cfg.agents) {
      const rec = deployments.find((d) => d.agent === a.id && d.skillId === id);
      const there = g.locations.some((l) => rootOf(l)?.relayAgents.includes(a.id));
      deployment[a.id] = rec ? rec.status : there ? "unrecorded" : "not-deployed";
    }
    relay = {
      id,
      folder,
      libraryPath: lib.path,
      invocation: libraryInvocation(lib, id),
      targets,
      deployment,
    };
  }

  const libManual = relay?.invocation === "manual";
  const invocation: Record<Provider, Invocation> = {
    claude: meta.claudeManual || libManual ? "manual" : "auto",
    codex: meta.codexManual || libManual ? "manual" : "auto",
  };
  const native = {} as Record<Provider, boolean>;
  const intended = {} as Record<Provider, boolean>;
  const needsInjection = {} as Record<Provider, boolean>;
  for (const p of PROVIDERS) {
    native[p] = has(isolated[p] ? ISOLATED_ROOTS[p] : NATIVE_ROOTS[p]);
    const agent = relayAgent(cfg, p);
    const viaRelayFolder = g.locations.some((l) => rootOf(l)?.relayAgents.includes(p));
    // In Relay's "instructions" mode by-name skills aren't linked at all; they stay intended
    // (the user names them, Relay's block says where) but, being manual, are never injected.
    const libraryWants =
      !!relay && !!agent?.enabled && !!agent.skillsDir && relay.targets.includes(p);
    intended[p] = has(NATIVE_ROOTS[p]) || viaRelayFolder || libraryWants;
    needsInjection[p] = intended[p] && !native[p] && invocation[p] === "auto";
  }

  const first = g.locations[0];
  return {
    name: meta.name ?? g.lib?.id ?? basename(first?.path ?? g.realDir),
    description: meta.description,
    path: g.realDir,
    skillMd: join(g.realDir, "SKILL.md"),
    sourceRoot: first?.root ?? "relay-agent",
    locations: g.locations,
    invocation,
    native,
    intended,
    needsInjection,
    relay,
    conflicts: [],
  };
}

export interface SkillIndexEntry {
  name: string;
  description: string | null;
  /** Absolute path of the SKILL.md the agent should read. */
  path: string;
}

/** The skills the engine must list for `provider`: never a native skill, never a manual one. */
export function skillsIndexFor(provider: Provider, res: SkillResolution): SkillIndexEntry[] {
  return res.skills
    .filter((s) => s.needsInjection[provider] && s.invocation[provider] === "auto")
    .map((s) => ({ name: s.name, description: s.description, path: s.skillMd }));
}
