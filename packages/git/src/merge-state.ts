// A merge that's under way, for undoing the turn that began it: whether there is one, calling it off
// without touching a file, and putting it back for Redo. What Redo needs (the other side, the message
// and the index with its conflicts) is one Git object, named in the undo's record. No ref holds it: Redo
// ends with the next turn, and if Git cleaned it up before that, Redo refuses and changes nothing.
// quirk: GIT-056
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GitError } from "./errors.ts";
import { onceIndexIsFree } from "./index-lock.ts";
import { setIndexEntries } from "./keep.ts";
import { splitNul } from "./parse.ts";
import { locateHead } from "./repo.ts";
import type { Git } from "./run.ts";
import { underWay } from "./under-way.ts";

/** Git reads MERGE_HEAD last here: with it in place the merge is under way again. */
const FILES = ["MERGE_MSG", "MERGE_MODE", "MERGE_HEAD"] as const;

interface SavedMerge {
  /** What was merged into. */
  onto: string;
  files: Partial<Record<(typeof FILES)[number], string>>;
  /** The paths whose entries differ from `onto`, and those entries, as `update-index --index-info` reads them. */
  paths: string[];
  entries: string[];
}

const readText = (file: string): Promise<string | null> =>
  readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });

/** The commits being merged in at `at`, or "" when no merge is under way. */
export async function mergeUnderWay(git: Git, at: string): Promise<string> {
  const { gitDir } = await locateHead(git, at);
  return mergeIn(gitDir);
}

const mergeIn = async (gitDir: string) =>
  ((await readText(path.join(gitDir, "MERGE_HEAD"))) ?? "").trim().split(/\s+/).join(" ");

/** Writes down the merge under way at `at`, for `returnMerge`. Returns the object's id. */
export async function saveMerge(git: Git, at: string): Promise<string> {
  const { root: cwd, gitDir, head } = await locateHead(git, at);
  if (!head) throw new GitError("invalid", "There's no commit to merge into");
  const files: SavedMerge["files"] = {};
  for (const name of FILES) {
    const text = await readText(path.join(gitDir, name));
    if (text !== null) files[name] = text;
  }
  const diff = await git.run(
    ["diff-index", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", head],
    { cwd },
  );
  const paths = new Set<string>();
  const entries: string[] = [];
  const parts = splitNul(diff.stdout).map((b) => b.toString("utf8"));
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode = "", , oid = "", status = ""] = (parts[i] as string).split(" ");
    const file = parts[i + 1] as string;
    paths.add(file);
    if (status !== "U" && status !== "D") entries.push(`${mode} ${oid}\t${file}`);
  }
  // `<mode> <blob> <stage>\t<path>`, which `--index-info` takes as it is.
  for (const b of splitNul((await git.run(["ls-files", "-u", "-z"], { cwd })).stdout)) {
    const entry = b.toString("utf8");
    paths.add(entry.slice(entry.indexOf("\t") + 1));
    entries.push(entry);
  }
  const saved: SavedMerge = { onto: head, files, paths: [...paths], entries };
  return git.text(["hash-object", "-w", "--stdin"], { cwd, input: JSON.stringify(saved) });
}

/**
 * Calls off the merge of `merging` at `at`: Git forgets it, and its index is HEAD's again. Git starts
 * a merge only when nothing is staged, so what's staged came with it. No file is touched, unlike
 * `git merge --abort`. Edits Git set aside for the merge (`merge.autoStash`) go to the stash list.
 */
export async function callOffMerge(git: Git, at: string, merging: string): Promise<void> {
  const { root: cwd, gitDir } = await locateHead(git, at);
  if ((await mergeIn(gitDir)) !== merging) {
    throw new GitError("invalid", "The merge changed meanwhile");
  }
  // It takes the index's lock first, so with that taken nothing is done.
  const args = ["-c", "core.hooksPath=/dev/null", "reset", "-q", "--mixed"];
  const r = await onceIndexIsFree(() => git.run(args, { cwd, okCodes: [0, 128] }));
  if (r.code !== 0 || underWay(gitDir) !== null) {
    throw new GitError("git-failed", "Git couldn't call off the merge", { stderr: r.stderr });
  }
}

/**
 * Whether the merge saved as `id` can be put back at `at`, and how: call what this returns once the
 * files are back. Null when it's still under way. Throws `invalid` with nothing changed when it can't be.
 */
export async function returnMerge(
  git: Git,
  at: string,
  id: string,
): Promise<(() => Promise<void>) | null> {
  const { root: cwd, gitDir, head } = await locateHead(git, at);
  const blob = await git.run(["cat-file", "blob", id], { cwd, okCodes: [0, 128] });
  if (blob.code !== 0) throw new GitError("invalid", "Git no longer has the merge");
  const saved = JSON.parse(blob.stdout.toString("utf8")) as SavedMerge;
  const merging = (saved.files.MERGE_HEAD ?? "").trim().split(/\s+/);
  if ((await mergeIn(gitDir)) === merging.join(" ")) return null;
  const other = underWay(gitDir);
  if (other) throw new GitError("invalid", `There's ${other} under way here`);
  if (head !== saved.onto) throw new GitError("invalid", "HEAD moved since the merge");
  for (const commit of merging) {
    const has = await git.run(["cat-file", "-e", commit], { cwd, okCodes: [0, 1, 128] });
    if (has.code !== 0) throw new GitError("invalid", "Git no longer has what was merged in");
  }
  return async () => {
    // A path's one entry goes before its three conflicting ones come.
    const gone = saved.paths.map((p) => `0 ${"0".repeat(head.length)}\t${p}`);
    if (!(await setIndexEntries(git, cwd, [...gone, ...saved.entries]))) {
      throw new GitError("git-failed", "Git couldn't set the merge's index");
    }
    for (const name of FILES) {
      const text = saved.files[name];
      if (text !== undefined) await writeFile(path.join(gitDir, name), text);
    }
  };
}
