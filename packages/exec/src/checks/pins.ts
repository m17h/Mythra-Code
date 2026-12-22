// The scripts a reproduction check runs, pinned as they were approved (M4.4): the files its command
// names, those the package.json scripts it reaches name, the scripts themselves, a Makefile or
// justfile, and any declared `inputs`. Every run gets the approved versions, whatever its tree
// holds, so an attempt can't pass by editing the check. What a script imports isn't followed: the
// Receipt's test flags cover edited helpers.
//
// A pin is content in one form (LF line endings; for a package.json only the scripts the command
// reaches), so its digest is the same from a checkout with CRLF and from a Git tree.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CheckDefinition } from "@mythra/protocol";
import { reachableScripts, referencedScripts } from "./definition.ts";

export type PinnedCommand = Pick<CheckDefinition, "command"> &
  Partial<Pick<CheckDefinition, "cwd" | "inputs">>;

export interface Pin {
  /** Relative to the checkout, `/` separators. */
  path: string;
  digest: string;
  bytes: Buffer;
}

/**
 * The regular files among `paths` in one tree, with their bytes. Anything else is left out. One
 * bigger than MAX_PIN_BYTES comes back cut one byte past it: it's refused as a pin, never equal to one.
 */
export type ReadFiles = (paths: readonly string[]) => Promise<Map<string, Buffer>>;

export const MAX_PIN_BYTES = 1024 * 1024;
const MAX_PINS = 50;
const MAX_NAMES = 200;
const TOOL_FILES: Record<string, readonly string[]> = {
  make: ["GNUmakefile", "makefile", "Makefile"],
  just: ["justfile", "Justfile", ".justfile"],
};

/** Paths a command line names, relative to the checkout: `node a.mjs`, `pytest t.py::x`, `--c=b.ts`. */
export function namedPaths(line: string, cwd = "."): string[] {
  const out = new Set<string>();
  const add = (p: string) => {
    const rel = path.posix.normalize(path.posix.join(cwd.replaceAll("\\", "/"), p));
    if (rel !== "." && !rel.startsWith("..") && out.size < MAX_NAMES) out.add(rel);
  };
  for (const part of line.split(/&&|\|\||[;|]/)) {
    const words = [...part.matchAll(/"([^"]*)"|'([^']*)'|[^\s"'&<>()]+/g)].map(
      (m) => m[1] ?? m[2] ?? m[0],
    );
    for (const f of TOOL_FILES[(words[0] ?? "").toLowerCase()] ?? []) add(f);
    for (const word of words) {
      const p = word
        .replace(/^(?:--?[\w.-]+|[A-Za-z_]\w*)=/, "")
        .replace(/::.*$|:\d+(?::\d+)?$/, "")
        .replaceAll("\\", "/");
      if (p === "" || /^(?:-|\/|~|[A-Za-z]:)|[*?[\]{}$%!]/.test(p)) continue;
      add(p);
    }
  }
  return [...out];
}

const manifestOf = (def: PinnedCommand): string | null =>
  referencedScripts(def.command).length > 0
    ? path.posix.normalize(path.posix.join((def.cwd ?? ".").replaceAll("\\", "/"), "package.json"))
    : null;

function pin(rel: string, bytes: Buffer): Pin {
  return { path: rel, digest: createHash("sha256").update(bytes).digest("hex"), bytes };
}

/** LF line endings, byte for byte otherwise; a binary file stays as it is. */
function canonical(bytes: Buffer): Buffer {
  if (bytes.subarray(0, 8192).includes(0)) return bytes;
  return Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

function parseManifest(bytes: Buffer | null | undefined): Record<string, unknown> | null {
  if (!bytes) return null;
  try {
    // quirk: PLATFORM-014
    const pkg: unknown = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    return pkg !== null && typeof pkg === "object" && !Array.isArray(pkg)
      ? (pkg as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function scriptsIn(pkg: Record<string, unknown> | null): Record<string, unknown> {
  const s = pkg?.scripts;
  return s !== null && typeof s === "object" ? (s as Record<string, unknown>) : {};
}

/**
 * The scripts `def` runs, each from the first of `sources` that has it. A command that names no file
 * and reaches no script (`cargo test`) has none.
 */
export async function scriptPins(
  def: PinnedCommand,
  sources: readonly ReadFiles[],
): Promise<Pin[]> {
  const manifest = manifestOf(def);
  let scripts: Record<string, string> = {};
  for (const read of manifest ? sources : []) {
    const found = scriptsIn(parseManifest((await read([manifest ?? ""])).get(manifest ?? "")));
    scripts = reachableScripts(def.command, found);
    if (Object.keys(scripts).length > 0) break;
  }
  const pins = new Map<string, Pin>();
  if (manifest && Object.keys(scripts).length > 0) {
    const sorted = Object.entries(scripts).sort(([a], [b]) => (a < b ? -1 : 1));
    const bytes = Buffer.from(JSON.stringify(Object.fromEntries(sorted)), "utf8");
    pins.set(manifest.toLowerCase(), pin(manifest, bytes));
  }
  const lines = [def.command, ...Object.values(scripts)];
  const declared = (def.inputs ?? []).map((p) => path.posix.normalize(p.replaceAll("\\", "/")));
  let wanted = [...new Set([...declared, ...lines.flatMap((l) => namedPaths(l, def.cwd))])];
  wanted = wanted.filter((p) => p !== manifest);
  for (const read of sources) {
    if (wanted.length === 0) break;
    const found = await read(wanted);
    for (const [rel, bytes] of found) {
      // Two spellings of one file on a case-insensitive disk are one pin.
      const key = rel.toLowerCase();
      if (!pins.has(key) && pins.size < MAX_PINS) pins.set(key, pin(rel, canonical(bytes)));
    }
    wanted = wanted.filter((p) => !found.has(p));
  }
  return [...pins.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * The scripts an attempt changed that aren't as approved: edited, deleted, or written by the attempt
 * and never approved. `changed` holds every path its diff names; `read` reads its files.
 */
export async function editedScripts(
  def: PinnedCommand,
  approved: readonly Pick<Pin, "path" | "digest">[],
  read: ReadFiles,
  changed: ReadonlySet<string>,
): Promise<string[]> {
  const inputs = [...(def.inputs ?? []), ...approved.map((p) => p.path)];
  const own = new Map((await scriptPins({ ...def, inputs }, [read])).map((p) => [p.path, p]));
  const ok = new Map(approved.map((p) => [p.path, p.digest]));
  return [...new Set([...ok.keys(), ...own.keys()])]
    .filter((p) => changed.has(p) && ok.get(p) !== own.get(p)?.digest)
    .sort();
}

/** Puts the approved scripts into a copy. Returns the paths that weren't as approved. */
export async function placePins(
  dir: string,
  def: PinnedCommand,
  pins: readonly Pin[],
): Promise<string[]> {
  const manifest = manifestOf(def);
  const placed: string[] = [];
  for (const p of pins) {
    const file = path.join(dir, p.path);
    const now = await readRegular(file);
    const text = p.path === manifest ? withScripts(def.command, now, p.bytes) : p.bytes;
    if (now !== null && canonical(now).equals(canonical(text))) continue;
    await makePlace(dir, p.path);
    // Batch files need CRLF, and a file that had it keeps it.
    const crlf = /\.(cmd|bat)$/i.test(p.path) || now?.includes("\r\n") === true;
    const lf = text.toString("latin1");
    await writeFile(file, crlf && !text.includes(0) ? lf.replaceAll("\n", "\r\n") : lf, "latin1");
    placed.push(p.path);
  }
  return placed;
}

/**
 * The copy's package.json with the approved scripts, and none it added to what the command runs. One
 * the attempt broke stays broken: its run has to show that.
 */
function withScripts(command: string, now: Buffer | null, approved: Buffer): Buffer {
  const pkg = now ? parseManifest(now) : { private: true };
  if (!pkg) return now ?? approved;
  const pinned = JSON.parse(approved.toString("utf8")) as Record<string, string>;
  const scripts = { ...scriptsIn(pkg), ...pinned };
  for (const name of Object.keys(reachableScripts(command, scripts))) {
    if (!(name in pinned)) delete scripts[name];
  }
  if (JSON.stringify(scripts) === JSON.stringify(scriptsIn(pkg)) && now) return now;
  return Buffer.from(`${JSON.stringify({ ...pkg, scripts }, null, 2)}\n`, "utf8");
}

async function readRegular(file: string): Promise<Buffer | null> {
  const info = await lstat(file).catch(() => null);
  return info?.isFile() ? readFile(file) : null;
}

/** Makes room for a file: folders on the way are made, and a link in the way goes, never followed. */
async function makePlace(dir: string, rel: string): Promise<void> {
  const parts = rel.split("/");
  let at = dir;
  for (const [i, name] of parts.entries()) {
    at = path.join(at, name);
    const info = await lstat(at).catch(() => null);
    const last = i === parts.length - 1;
    if (info && !(last ? info.isFile() : info.isDirectory())) await rm(at, { recursive: true });
    if (!last && !info?.isDirectory()) await mkdir(at, { recursive: true });
  }
}
