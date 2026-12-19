import { execFileSync } from "node:child_process";
import { repoRoot } from "./proc.mjs";

/** Paths (forward slashes, repo-relative) of tracked and untracked-but-not-ignored files. */
export function listRepoFiles(root = repoRoot) {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    },
  );
  return [...new Set(out.split("\0").filter(Boolean))];
}

/** Handwritten-code extensions that the size and quirk checks look at. */
export const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|rs)$/;

/** Folders that hold no Mythra 2.x source: history, prose and copied assets. */
export const NON_SOURCE_DIRS = /^(?:legacy|docs|assets)\//;
