// The files a message can mention (decisions/0010, M3.29): what `git ls-files` lists from a folder in
// a work tree, which is the tracked files plus the untracked ones the ignore rules don't exclude,
// bounded. Paths are relative to that folder and `/`-separated, as Git prints them.
//
// The list isn't proof that a path is safe to hand on: Git for Windows lists the files *through* a
// junction, and a symlink by its own name wherever it points. The caller resolves the real path of
// each path it returns.
// quirk: GIT-025
import { isGitError } from "./errors.ts";
import { splitNul } from "./parse.ts";
import type { Git } from "./run.ts";

export interface ListFilesOptions {
  /** Most paths returned; more sets `truncated`. */
  maxFiles: number;
  /** Only the tracked files (the index), as a new worktree of this commit would have them. */
  tracked?: boolean;
  /** Most bytes of Git's output read (default 8 MiB). */
  maxBytes?: number;
  /** The untracked walk can be slow in a big tree; past this the index alone is listed. */
  timeoutMs?: number;
}

export interface ListedFiles {
  files: string[];
  /** Git had more to list than `maxFiles` or `maxBytes` allowed, or only the index was listed. */
  truncated: boolean;
}

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export async function listFiles(git: Git, cwd: string, o: ListFilesOptions): Promise<ListedFiles> {
  const maxBytes = o.maxBytes ?? MAX_BYTES;
  const run = (args: string[]) =>
    git.run(["ls-files", "-z", "--deduplicate", ...args], {
      cwd,
      maxOutputBytes: maxBytes,
      truncateOutput: true,
      timeoutMs: o.timeoutMs ?? TIMEOUT_MS,
    });
  let partial = false;
  const args = o.tracked ? ["--cached"] : ["--cached", "--others", "--exclude-standard"];
  let r = await run(args).catch((err: unknown) => {
    if (o.tracked || !isGitError(err, "timeout")) throw err;
    return null;
  });
  if (!r) {
    // Too slow to find the untracked files: the tracked ones still help.
    partial = true;
    r = await run(["--cached"]);
  }
  const parts = splitNul(r.stdout);
  // A cut-off listing ends in part of a path.
  if (r.truncated && r.stdout.at(-1) !== 0) parts.pop();
  const files: string[] = [];
  for (const p of parts) {
    if (files.length === o.maxFiles) return { files, truncated: true };
    if (p.length > 0) files.push(p.toString("utf8"));
  }
  return { files, truncated: partial || r.truncated };
}
