// The files of a folder outside any Git work tree (a chat's own folder, a project that isn't a
// repository), which has no ignore rules to read: a bounded breadth-first walk that never follows
// or lists a link or junction and skips the folders that hold version control, dependencies and
// builds. Paths are relative to the folder and `/`-separated, like Git's.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const SKIP = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".cache",
  "target",
]);

export interface WalkLimits {
  maxFiles: number;
  /** Folders read, the walk's cost bound for a tree of empty folders. */
  maxDirs: number;
}

export async function walkFiles(
  root: string,
  o: WalkLimits,
): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const dirs = [""];
  for (let next = 0; next < dirs.length; next++) {
    if (next === o.maxDirs) return { files, truncated: true };
    const rel = dirs[next] ?? "";
    let entries: Dirent[];
    try {
      entries = await readdir(rel ? join(root, rel) : root, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      // A junction reads as a link too: neither is followed nor offered.
      if (e.isSymbolicLink()) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) dirs.push(path);
      } else if (e.isFile()) {
        if (files.length === o.maxFiles) return { files, truncated: true };
        files.push(path);
      }
    }
  }
  return { files, truncated: false };
}
