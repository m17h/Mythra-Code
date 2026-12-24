import { splitNul } from "./parse.ts";
import { normalizePath } from "./paths.ts";
import { locateRepo } from "./repo.ts";
import type { Git } from "./run.ts";

export type FileStatus =
  "added" | "modified" | "deleted" | "renamed" | "copied" | "type-changed" | "unknown";

interface FileChange {
  path: string;
  /** The source path of a rename or copy. */
  oldPath: string | null;
  status: FileStatus;
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
  /** Null for binary files. */
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /** Present in the working tree but not staged when the later snapshot was taken. */
  untracked: boolean;
  /** Blob size of the newer side (the older one for deletions); null for submodules. */
  size: number | null;
  large: boolean;
}

export interface DiffLimits {
  /** Files listed in `files`; totals still count every file. Default 2,000. */
  maxFiles?: number;
  /** A blob over this is `large`. Default 1 MiB. */
  largeFileBytes?: number;
  /** Detect renames. Default true. */
  renames?: boolean;
}

export interface DiffSummary {
  from: string;
  to: string;
  files: FileChange[];
  totalFiles: number;
  additions: number;
  deletions: number;
  binaryFiles: number;
  truncated: boolean;
}

export interface PatchOptions {
  /** For a rename: the old path, so the pair stays together. */
  oldPath?: string | null;
  maxBytes?: number;
  contextLines?: number;
}

export interface FilePatch {
  patch: string;
  truncated: boolean;
  binary: boolean;
}

// Diffs never run a repository's diff driver or textconv program (GIT-002).
const SAFE_DIFF = ["--no-ext-diff", "--no-textconv"];
const MAX_PATCH = 1024 * 1024;
const STATUS: Record<string, FileStatus> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type-changed",
};

async function emptyTree(git: Git, cwd: string): Promise<string> {
  return git.text(["hash-object", "-t", "tree", "--stdin"], { cwd, input: "" });
}

/** Changes from `from` (a tree-ish, or null for nothing) to `to`. */
export async function diffTrees(
  git: Git,
  at: string,
  from: string | null,
  to: string,
  limits: DiffLimits & { untrackedIn?: string | null } = {},
): Promise<DiffSummary> {
  // From any folder in the repository: `diff-tree` names paths from its top.
  const cwd = normalizePath(at);
  const a = from ?? (await emptyTree(git, cwd));
  const rename = limits.renames === false ? ["--no-renames"] : ["-M"];
  const [diff, untracked] = await Promise.all([
    git.run(["diff-tree", "-r", "-z", ...SAFE_DIFF, ...rename, "--raw", "--numstat", a, to], {
      cwd,
    }),
    limits.untrackedIn ? addedPaths(git, cwd, limits.untrackedIn, to) : new Set<string>(),
  ]);
  // Every file's `--raw` record comes first, then every file's counts, in the same order.
  const { files, rest } = parseRaw(splitNul(diff.stdout));
  const counts = parseNumstat(rest);
  files.forEach((f, i) => {
    const c = counts[i];
    if (c) {
      f.additions = c.additions;
      f.deletions = c.deletions;
      f.binary = c.additions === null;
    }
    f.untracked = untracked.has(f.path);
  });
  const sizes = await blobSizes(git, cwd, files);
  const large = limits.largeFileBytes ?? 1024 * 1024;
  for (const f of files) {
    f.size = sizes.get(f.status === "deleted" ? f.oldOid : f.newOid) ?? null;
    f.large = f.size !== null && f.size > large;
  }
  const max = limits.maxFiles ?? 2000;
  return {
    from: a,
    to,
    files: files.slice(0, max),
    totalFiles: files.length,
    additions: files.reduce((n, f) => n + (f.additions ?? 0), 0),
    deletions: files.reduce((n, f) => n + (f.deletions ?? 0), 0),
    binaryFiles: files.filter((f) => f.binary).length,
    truncated: files.length > max,
  };
}

/** The patch of one file between two tree-ishes, cut at `maxBytes`. */
export async function filePatch(
  git: Git,
  at: string,
  from: string | null,
  to: string,
  path: string,
  o: PatchOptions = {},
): Promise<FilePatch> {
  const { root: cwd } = await locateRepo(git, at);
  const a = from ?? (await emptyTree(git, cwd));
  const paths = o.oldPath && o.oldPath !== path ? [o.oldPath, path] : [path];
  const r = await git.run(
    [
      "diff-tree",
      "-p",
      "-r",
      "-M",
      ...SAFE_DIFF,
      `-U${o.contextLines ?? 3}`,
      a,
      to,
      "--",
      ...paths,
    ],
    { cwd, maxOutputBytes: o.maxBytes ?? MAX_PATCH, truncateOutput: true },
  );
  const patch = r.stdout.toString("utf8");
  return { patch, truncated: r.truncated, binary: /^Binary files .* differ$/m.test(patch) };
}

/**
 * The patches of several files between two trees, without context lines, in one command. `paths` are files
 * that differ between them; one over 1 MiB is cut there, as `filePatch` does.
 */
export async function filePatches(
  git: Git,
  at: string,
  from: string,
  to: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const { root: cwd } = await locateRepo(git, at);
  if (paths.length > 1) {
    const args = ["diff-tree", "-p", "-r", "-M", ...SAFE_DIFF, "-U0", from, to, "--", ...paths];
    const max = { maxOutputBytes: MAX_PATCH * paths.length, truncateOutput: true };
    const r = await git.run(args, { cwd, ...max });
    // Every line of a file starts with a sign, so only a header starts like this.
    const each = r.stdout.toString("utf8").split(/(?<=\n)(?=diff --git )/);
    // They come in the order of the paths' bytes. One that changed its type has two, so they're asked for alone.
    if (!r.truncated && each.length === paths.length) {
      const sorted = [...paths].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      return new Map(sorted.map((p, i) => [p, each[i] as string]));
    }
  }
  const out = new Map<string, string>();
  for (const p of paths) {
    out.set(p, (await filePatch(git, cwd, from, to, p, { contextLines: 0 })).patch);
  }
  return out;
}

/** The files of the `--raw` records, and what follows those. */
function parseRaw(parts: Buffer[]): { files: FileChange[]; rest: Buffer[] } {
  const files: FileChange[] = [];
  let i = 0;
  for (; i < parts.length; i++) {
    const header = (parts[i] as Buffer).toString("utf8");
    if (!header.startsWith(":")) break;
    const [oldMode = "", newMode = "", oldOid = "", newOid = "", code = ""] = header
      .slice(1)
      .split(" ");
    const letter = code.charAt(0);
    const twoPaths = letter === "R" || letter === "C";
    const first = parts[++i]?.toString("utf8") ?? "";
    const second = twoPaths ? (parts[++i]?.toString("utf8") ?? "") : null;
    files.push({
      path: second ?? first,
      oldPath: twoPaths ? first : null,
      status: STATUS[letter] ?? "unknown",
      oldMode,
      newMode,
      oldOid,
      newOid,
      additions: 0,
      deletions: 0,
      binary: false,
      untracked: false,
      size: null,
      large: false,
    });
  }
  return { files, rest: parts.slice(i) };
}

function parseNumstat(parts: Buffer[]): { additions: number | null; deletions: number | null }[] {
  const out: { additions: number | null; deletions: number | null }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const [add = "", del = "", rest = ""] = (parts[i] as Buffer).toString("utf8").split("\t");
    if (rest === "") i += 2; // rename/copy: the two paths follow as their own fields
    out.push({
      additions: add === "-" ? null : Number(add),
      deletions: del === "-" ? null : Number(del),
    });
  }
  return out;
}

async function addedPaths(
  git: Git,
  cwd: string,
  fromTree: string,
  toTree: string,
): Promise<Set<string>> {
  const r = await git.run(
    ["diff-tree", "-r", "-z", "--no-renames", "--name-only", "--diff-filter=A", fromTree, toTree],
    { cwd },
  );
  return new Set(splitNul(r.stdout).map((p) => p.toString("utf8")));
}

async function blobSizes(git: Git, cwd: string, files: FileChange[]): Promise<Map<string, number>> {
  const oids = new Set<string>();
  for (const f of files) {
    const mode = f.status === "deleted" ? f.oldMode : f.newMode;
    const oid = f.status === "deleted" ? f.oldOid : f.newOid;
    if (mode !== "160000" && !/^0+$/.test(oid)) oids.add(oid);
  }
  const sizes = new Map<string, number>();
  if (oids.size === 0) return sizes;
  const out = await git.text(["cat-file", "--batch-check=%(objectname) %(objectsize)"], {
    cwd,
    input: `${[...oids].join("\n")}\n`,
  });
  for (const line of out.split("\n")) {
    const [oid, size] = line.split(" ");
    if (oid && size && size !== "missing") sizes.set(oid, Number(size));
  }
  return sizes;
}
