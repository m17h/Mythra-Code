// The layered view of the instructions an agent gets in a project (M3.17), for a thread that runs at
// the project root:
// - global and ancestor layers come from Agent Relay's resolver (`resolveInstructions`), read-only;
// - project and nested layers are found here by walking the project, and can be edited.

import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, normalize, relative, resolve } from "node:path";
import type {
  InstructionFileKind,
  InstructionLayerInfo,
  InstructionLoad,
  InstructionsOverview,
  InstructionsProblem,
  ProviderId,
} from "@mythra/protocol";
import { isWithin, type RelayEnv, resolveInstructions, sameName, samePath } from "@mythra/relay";
import { claudeImports, readSyncFiles } from "./sync.ts";
import { readTextFile, type TextFile, type WriteResult, writeTextFile } from "./textfile.ts";

/** Codex's default `project_doc_max_bytes`: project AGENTS.md text past this is cut (quirk: CODEX-049). */
const CODEX_PROJECT_DOC_CAP = 32 * 1024;
const RELAY_BLOCK = "<!-- agent-relay:start";

const FILE_KINDS: readonly [string, InstructionFileKind][] = [
  ["AGENTS.md", "agents"],
  ["AGENTS.override.md", "agentsOverride"],
  ["CLAUDE.md", "claude"],
  ["CLAUDE.local.md", "claudeLocal"],
];
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "__pycache__",
]);

/** `/`-separated path of `p` relative to `root`. */
function relSlash(root: string, p: string): string {
  return relative(root, p).split(/[\\/]/).join("/");
}

function kindOf(relPath: string): InstructionFileKind | null {
  const parts = relPath.split(/[\\/]/);
  const name = parts.at(-1) ?? "";
  if (parts.length >= 2 && sameName(parts.at(-2) ?? "", ".claude")) {
    return sameName(name, "CLAUDE.md") ? "claudeDir" : null;
  }
  return FILE_KINDS.find(([n]) => sameName(n, name))?.[1] ?? null;
}

interface Found {
  dir: string;
  path: string;
  kind: InstructionFileKind;
}

function matchKind(name: string): InstructionFileKind | null {
  return FILE_KINDS.find(([n]) => sameName(n, name))?.[1] ?? null;
}

/** A link to a file is listed, since agents read through it. */
const linksToFile = (path: string) =>
  stat(path).then(
    (s) => s.isFile(),
    () => false,
  );

/** Breadth-first, links to folders not followed, hidden and build folders skipped. */
async function scanProject(
  root: string,
  maxDirs: number,
): Promise<{ found: Found[]; truncated: boolean }> {
  const found: Found[] = [];
  const queue = [root];
  let visited = 0;
  while (queue.length) {
    const dir = queue.shift() as string;
    if (++visited > maxDirs) return { found, truncated: true };
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const link = e.isSymbolicLink() && matchKind(e.name) !== null;
      if (e.isFile() || (link && (await linksToFile(join(dir, e.name))))) {
        const kind = matchKind(e.name);
        if (kind) found.push({ dir, path: join(dir, e.name), kind });
      } else if (e.isDirectory()) {
        if (sameName(e.name, ".claude")) {
          const inner = await readdir(join(dir, e.name)).catch(() => [] as string[]);
          const name = inner.find((n) => sameName(n, "CLAUDE.md"));
          if (name) found.push({ dir, path: join(dir, e.name, name), kind: "claudeDir" });
        } else if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) {
          queue.push(join(dir, e.name));
        }
      }
    }
  }
  return { found, truncated: false };
}

function loadsFor(
  f: Found,
  isRoot: boolean,
  all: Found[],
  imported: string[],
): InstructionLayerInfo["loads"] {
  const nested: InstructionLoad = "onDemand";
  if (f.kind === "agents" || f.kind === "agentsOverride") {
    const shadowed =
      f.kind === "agents" && all.some((o) => o.dir === f.dir && o.kind === "agentsOverride");
    // quirk: CODEX-049 (root→cwd chain at startup; deeper files only by the model's own convention)
    const codex: InstructionLoad = shadowed ? "shadowed" : isRoot ? "startup" : nested;
    // quirk: CLAUDE-069 (Claude never reads AGENTS.md unless a CLAUDE.md imports it)
    const claude: InstructionLoad = imported.some((p) => samePath(p, f.path)) ? "imported" : "no";
    return { claude, codex };
  }
  // quirk: CLAUDE-070 (CLAUDE.md below the working folder loads only when Claude reads files there)
  return { claude: isRoot ? "startup" : nested, codex: "no" };
}

export interface DiscoverOptions {
  env?: RelayEnv | undefined;
  /** Per-provider Isolated switch: globals are then injected by the engine, not loaded natively. */
  isolated?: Partial<Record<ProviderId, boolean>> | undefined;
  /** Folders to visit before giving up with `scanTruncated`. Default 4000. */
  maxDirs?: number | undefined;
}

async function relayLayers(root: string, opts: DiscoverOptions): Promise<InstructionLayerInfo[]> {
  const resolution = await resolveInstructions({
    env: opts.env,
    checkout: root,
    isolated: opts.isolated,
  });
  const byPath = new Map<string, InstructionLayerInfo>();
  for (const l of resolution.layers) {
    const ancestor = l.source === "project";
    if (ancestor && isWithin(l.realPath, root)) continue; // our own scan covers these
    const key = l.realPath; // real paths come back in on-disk case
    const load: InstructionLoad = l.native ? "startup" : "injected";
    const prev = byPath.get(key);
    if (prev) {
      prev.loads[l.provider] = load;
      continue;
    }
    byPath.set(key, {
      scope: ancestor ? "ancestor" : "global",
      kind: kindOf(l.path),
      source: l.source,
      path: l.path,
      relPath: null,
      readOnly: true,
      bytes: l.bytes,
      revision: null,
      loads: { [l.provider]: load },
      relayBlock: l.relayBlock,
    });
  }
  return [...byPath.values()];
}

export async function discoverInstructions(
  projectRoot: string,
  opts: DiscoverOptions = {},
): Promise<InstructionsOverview> {
  const root = await realpath(resolve(projectRoot)).catch(() => resolve(projectRoot));
  const problems: InstructionsProblem[] = [];
  const [globals, scan] = await Promise.all([
    relayLayers(root, opts),
    scanProject(root, opts.maxDirs ?? 4000),
  ]);
  if (scan.truncated) {
    problems.push({
      kind: "scanTruncated",
      detail: `Stopped after ${opts.maxDirs ?? 4000} folders.`,
    });
  }
  const files = new Map<string, TextFile>();
  for (const f of scan.found) files.set(f.path, await readTextFile(f.path));
  const imported = scan.found
    .filter((f) => f.kind === "claude" || f.kind === "claudeDir" || f.kind === "claudeLocal")
    .flatMap((f) => claudeImports(f.path, files.get(f.path)?.text ?? ""));
  // A CLAUDE.md that is a link to AGENTS.md reads the same as one that imports it.
  for (const f of scan.found) {
    if (f.kind !== "claude") continue;
    const real = await realpath(f.path).catch(() => f.path);
    if (!samePath(real, f.path)) imported.push(real);
  }

  const layers: InstructionLayerInfo[] = [...globals];
  for (const f of scan.found) {
    const file = files.get(f.path) as TextFile;
    if (!file.editable) {
      const kind = file.reason === "unsupportedEncoding" ? "unsupportedEncoding" : "unreadable";
      problems.push({
        kind,
        path: f.path,
        detail: `${basename(f.path)} can't be edited here (${file.reason}).`,
      });
    }
    const isRoot = samePath(f.dir, root);
    layers.push({
      scope: isRoot ? "project" : "nested",
      kind: f.kind,
      source: "project",
      path: f.path,
      relPath: relSlash(root, f.path),
      readOnly: await leadsOutside(root, f.path),
      bytes: file.bytes,
      revision: file.revision,
      loads: loadsFor(f, isRoot, scan.found, imported),
      relayBlock: file.text.includes(RELAY_BLOCK),
    });
  }

  const codexStartupBytes = layers
    .filter((l) => l.scope !== "global" && l.loads.codex === "startup")
    .reduce((n, l) => n + l.bytes, 0);
  if (codexStartupBytes > CODEX_PROJECT_DOC_CAP) {
    problems.push({
      kind: "codexDocOverCap",
      detail: `Codex reads only the first ${CODEX_PROJECT_DOC_CAP} bytes of project AGENTS.md files; these are ${codexStartupBytes}.`,
    });
  }

  const dirs = [...new Set(scan.found.filter((f) => f.kind !== "claudeLocal").map((f) => f.dir))];
  const sync = [];
  for (const dir of dirs) {
    const s = (await readSyncFiles(dir)).status;
    if (s.state === "diverged") {
      problems.push({
        kind: "diverged",
        path: dir,
        detail: "AGENTS.md and CLAUDE.md differ here.",
      });
    }
    sync.push(s);
  }
  return { projectRoot: root, layers, sync, problems };
}

/**
 * Whether a file in the project is a link to one outside it. A repository can hold such a link, and a
 * write goes through a link to its target, so these are shown but never written.
 */
export async function leadsOutside(projectRoot: string, path: string): Promise<boolean> {
  const real = await realpath(path).catch(() => null);
  if (!real) return false;
  const root = await realpath(resolve(projectRoot)).catch(() => resolve(projectRoot));
  return !isWithin(real, root);
}

/**
 * Writes one of the project's instruction files. `relPath` must name an instruction file inside the
 * project (global and ancestor layers are read-only); anything else is refused.
 */
export async function writeInstructionFile(
  projectRoot: string,
  relPath: string,
  text: string,
  expectedRevision: string | null,
): Promise<WriteResult> {
  const root = await realpath(resolve(projectRoot)).catch(() => resolve(projectRoot));
  const clean = normalize(relPath);
  const target = resolve(root, clean);
  if (!kindOf(clean)) return { status: "refused", reason: "not an instruction file name" };
  const parts = clean.split(/[\\/]/);
  if (
    parts.some((p) => p === ".." || p === ".git" || p === "node_modules") ||
    !isWithin(target, root)
  ) {
    return { status: "refused", reason: "outside the project" };
  }
  // The folder may be a link: check where it really points.
  const realDir = await realpath(dirname(target)).catch(() => null);
  if (realDir && !isWithin(realDir, root))
    return { status: "refused", reason: "outside the project" };
  if (await leadsOutside(root, target)) return { status: "refused", reason: "outside the project" };
  // A new file takes the line-ending style of its sibling, so a CRLF repo stays CRLF.
  const siblings = await readSyncFiles(
    sameName(parts.at(-2) ?? "", ".claude") ? dirname(dirname(target)) : dirname(target),
  );
  const sibling = [siblings.agents, siblings.claude].find((f) => f.exists && f.editable);
  const newFileStyle = sibling ? { eol: sibling.eol, bom: sibling.bom } : undefined;
  return writeTextFile(target, text, expectedRevision, newFileStyle ? { newFileStyle } : {});
}

export { readTextFile as readInstructionFile };
