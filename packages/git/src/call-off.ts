// A merge, rebase, cherry-pick or revert that's under way, for undoing the turn that began it: which one
// it is, calling it off without touching a file, and putting it back for Redo. What Redo needs (Git's notes
// about it, and the index with its conflicts) is one Git object, named in the undo's record. No ref holds
// it: Redo ends with the next turn, and if Git cleaned it up before that, Redo refuses and changes nothing.
// quirk: GIT-056
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GitError } from "./errors.ts";
import { onceIndexIsFree } from "./index-lock.ts";
import { setIndexEntries } from "./keep.ts";
import { splitNul } from "./parse.ts";
import { locateHead } from "./repo.ts";
import type { Git } from "./run.ts";
import { underWay } from "./under-way.ts";

export type OperationKind = "merge" | "rebase" | "cherry-pick" | "revert";

const HEADS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"] as const;
/** Git's notes, files and folders. Those that say it's under way come last. */
const NOTES = [
  ...["MERGE_MSG", "MERGE_MODE", "REBASE_HEAD", "sequencer", "rebase-merge", "rebase-apply"],
  ...HEADS,
];
/** Edits set aside for a rebase go to the stash list when it's called off, so they don't come back twice. */
const LEFT_OUT = "autostash";

interface SavedOperation {
  id: string;
  /** What HEAD is once it's called off. */
  onto: string;
  /** Only a rebase moves HEAD: the commit it was at, and the branch it had left (null for none). */
  rebase?: { head: string; branch: string | null; refs: string };
  /** By path in Git's folder, one character a byte: a rebase can hold patches of any bytes. */
  files: Record<string, string>;
  /** The paths whose entries differ from `onto`, and those entries, as `update-index --index-info` reads them. */
  paths: string[];
  entries: string[];
}

const readBytes = (file: string): Promise<string | null> =>
  readFile(file, "latin1").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });

/**
 * What's under way at `at`, as text that stays the same until it ends, or "" for nothing: a merge is the
 * commits merged in, the others start with their name. `git am` isn't known by any such text, so it's "".
 */
export async function operationUnderWay(git: Git, at: string): Promise<string> {
  return readId((await locateHead(git, at)).gitDir);
}

async function readId(gitDir: string): Promise<string> {
  const read = async (name: string) =>
    ((await readBytes(path.join(gitDir, name))) ?? "").trim().split(/\s+/).join(" ");
  // First: a rebase can stop at a merge or a pick of its own.
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    if (!existsSync(path.join(gitDir, dir))) continue;
    const [branch, from, onto] = await Promise.all(
      ["head-name", "orig-head", "onto"].map((f) => read(`${dir}/${f}`)),
    );
    return branch && from ? `rebase ${from} ${onto} ${branch}` : "";
  }
  const merging = await read("MERGE_HEAD");
  if (merging) return merging;
  // Several picks at once: `CHERRY_PICK_HEAD` moves on with them, where they began and the last one don't.
  const todo = ((await readBytes(path.join(gitDir, "sequencer/todo"))) ?? "").trim().split("\n");
  const [verb, last] = (todo.at(-1) ?? "").split(" ");
  if (last) {
    const kind = verb === "revert" ? "revert" : "cherry-pick";
    return `${kind} ${await read("sequencer/head")} ${last}`;
  }
  const picked = await read("CHERRY_PICK_HEAD");
  if (picked) return `cherry-pick ${picked}`;
  const reverted = await read("REVERT_HEAD");
  return reverted && `revert ${reverted}`;
}

export function operationKind(id: string): OperationKind {
  const word = id.split(" ", 1)[0];
  return word === "rebase" || word === "cherry-pick" || word === "revert" ? word : "merge";
}

/** What HEAD, now `head`, is once `id` is called off: a rebase gives its branch back as it was. */
export const headOnceCalledOff = <H extends string | null>(id: string, head: H): H | string =>
  operationKind(id) === "rebase" ? (id.split(" ")[1] as string) : head;

/** The branch a rebase left, or null: HEAD was detached, or it's no rebase. */
function branchLeft(id: string): string | null {
  const name = operationKind(id) === "rebase" ? id.split(" ").slice(3).join(" ") : "";
  return name.startsWith("refs/") ? name : null;
}

async function readNotes(gitDir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of NOTES) {
    const at = path.join(gitDir, name);
    const inside = name === name.toUpperCase() ? null : await readdir(at).catch(() => []);
    for (const file of inside?.sort().map((f) => `${name}/${f}`) ?? [name]) {
      if (file.endsWith(`/${LEFT_OUT}`)) continue;
      const text = await readBytes(path.join(gitDir, file));
      if (text !== null) files[file] = text;
    }
  }
  return files;
}

/** Writes down what's under way at `at`, for `returnOperation`. Returns the object's id. */
export async function saveOperation(git: Git, at: string): Promise<string> {
  const { root: cwd, gitDir, head } = await locateHead(git, at);
  if (!head) throw new GitError("invalid", "There's no commit to go back to");
  const id = await readId(gitDir);
  const onto = headOnceCalledOff(id, head);
  const files = await readNotes(gitDir);
  const diff = await git.run(
    ["diff-index", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", onto],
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
  const saved: SavedOperation = { id, onto, files, paths: [...paths], entries };
  if (operationKind(id) === "rebase") {
    // The names a rebase with merges gives its commits, which go with it.
    const names = ["for-each-ref", "--format=update %(refname) %(objectname)", "refs/rewritten/"];
    saved.rebase = { head, branch: branchLeft(id), refs: await git.text(names, { cwd }) };
  }
  return git.text(["hash-object", "-w", "--stdin"], { cwd, input: JSON.stringify(saved) });
}

/**
 * Calls off `id`, under way at `at`: Git forgets it, and its index is HEAD's again. Git starts these only
 * when nothing is staged (but for `git revert -n`), so what's staged came with it. No file is touched,
 * unlike `--abort`. Commits a cherry-pick or revert already made stay; a rebase's are left behind, and
 * HEAD is its branch again, which it hadn't moved yet. Edits Git set aside (`autoStash`) go to the stash list.
 */
export async function callOffOperation(git: Git, at: string, id: string): Promise<void> {
  const { root: cwd, gitDir } = await locateHead(git, at);
  const kind = operationKind(id);
  if ((await readId(gitDir)) !== id) throw new GitError("invalid", `The ${kind} changed meanwhile`);
  const run = async (...args: string[]) => {
    const all = ["-c", "core.hooksPath=/dev/null", ...args];
    const r = await onceIndexIsFree(() => git.run(all, { cwd, okCodes: [0, 1, 128] }));
    if (r.code !== 0) {
      throw new GitError("git-failed", `Git couldn't call off the ${kind}`, { stderr: r.stderr });
    }
    return r.stdout.toString("utf8").trim();
  };
  // The reset takes the index's lock first, so with that taken nothing is done.
  if (kind === "rebase") {
    const from = headOnceCalledOff(id, null) as string;
    const branch = branchLeft(id);
    if (branch && (await run("for-each-ref", "--format=%(objectname)", branch)) !== from) {
      throw new GitError("invalid", "The branch being rebased moved meanwhile");
    }
    await run("reset", "-q", "--mixed", from);
    if (branch) await run("symbolic-ref", "-m", "rebase: called off", "HEAD", branch);
    await run("rebase", "--quit");
  } else {
    await run("reset", "-q", "--mixed");
    // The picks still to come.
    if (existsSync(path.join(gitDir, "sequencer"))) await run("cherry-pick", "--quit");
  }
  if (underWay(gitDir) !== null) {
    throw new GitError("git-failed", `Git couldn't call off the ${kind}`);
  }
}

/**
 * Whether what's saved as `object` can be put back at `at`, and how: call what this returns once the
 * files are back. Null when it's still under way. Throws `invalid` with nothing changed when it can't be.
 */
export async function returnOperation(
  git: Git,
  at: string,
  object: string,
): Promise<(() => Promise<void>) | null> {
  const { root: cwd, gitDir, head, branch } = await locateHead(git, at);
  const blob = await git.run(["cat-file", "blob", object], { cwd, okCodes: [0, 128] });
  if (blob.code !== 0) throw new GitError("invalid", "Git no longer has what was called off");
  const saved = JSON.parse(blob.stdout.toString("utf8")) as SavedOperation;
  const { rebase } = saved;
  const kind = operationKind(saved.id);
  const now = await readId(gitDir);
  // Undo may have been cut short partway through calling it off.
  const cutShort = now !== "" && now === saved.id;
  if (cutShort && head === (rebase?.head ?? saved.onto)) {
    if (JSON.stringify(await readNotes(gitDir)) === JSON.stringify(saved.files)) return null;
  }
  const other = underWay(gitDir);
  if (other && !cutShort) throw new GitError("invalid", `There's ${other} under way here`);
  if (head !== saved.onto || (rebase && !cutShort && branch !== rebase.branch)) {
    throw new GitError("invalid", `HEAD moved since the ${kind}`);
  }
  const commits = HEADS.flatMap((name) => (saved.files[name] ?? "").trim().split(/\s+/));
  for (const commit of [...commits, rebase?.head]) {
    if (!commit) continue;
    const has = await git.run(["cat-file", "-e", commit], { cwd, okCodes: [0, 1, 128] });
    if (has.code !== 0) throw new GitError("invalid", `Git no longer has the ${kind}'s commits`);
  }
  return async () => {
    // A path's one entry goes before its three conflicting ones come.
    const gone = saved.paths.map((p) => `0 ${"0".repeat(head.length)}\t${p}`);
    if (!(await setIndexEntries(git, cwd, [...gone, ...saved.entries]))) {
      throw new GitError("git-failed", `Git couldn't set the ${kind}'s index`);
    }
    if (rebase) {
      if (rebase.refs) await git.run(["update-ref", "--stdin"], { cwd, input: `${rebase.refs}\n` });
      const detach = ["update-ref", "--no-deref", "-m", "rebase: brought back", "HEAD"];
      await git.run([...detach, rebase.head], { cwd });
    }
    for (const [name, text] of Object.entries(saved.files)) {
      const file = path.join(gitDir, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, "latin1");
    }
  };
}
