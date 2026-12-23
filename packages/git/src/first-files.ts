// A folder's own files as the first commit of its repository, so that worktrees and Land work in it from
// the start. Nobody has reviewed these files, so likely secrets, very large files and repositories inside
// are left out, kept out of later commits too, and reported (left-out.ts).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { addAll } from "./add-all.ts";
import { GitError } from "./errors.ts";
import { makeFirstCommit } from "./first-commit.ts";
import type { GitIdentity } from "./identity.ts";
import { type LeftOut, looksSecret, sortFiles, withoutSecretText } from "./left-out.ts";
import { locateHead } from "./repo.ts";
import type { Git } from "./run.ts";

/** Written only where there's no `.gitignore`. */
export const DEFAULT_IGNORE = `# Dependencies
node_modules/
.venv/
venv/
__pycache__/

# Build output
dist/
build/
out/
target/
.next/
.turbo/
.cache/
coverage/
*.log

# Secrets
.env
.env.*
!.env.example
*.pem
*.key

# System files
.DS_Store
Thumbs.db
desktop.ini
`;

/** Past these it's most likely not a code project, and every thread would get a copy of it all. */
export const FIRST_COMMIT_LIMITS = { files: 50_000, bytes: 1024 ** 3 };

export interface FirstFiles {
  /** Null when there's too much for a first commit: then nothing was committed. */
  commit: string | null;
  /** How many files it has. */
  files: number;
  leftOut: LeftOut[];
  /** A `.gitignore` was written. */
  wroteIgnore: boolean;
}

/** An `info/exclude` line for exactly this path. A line can't hold a line break, so `?` stands for it. */
function excludeLine(p: string): string {
  return `/${p.replace(/[\\*?[]/g, "\\$&").replace(/[\r\n]/g, "?")}`.replace(/ $/, "\\ ");
}

// quirk: GIT-044
/** Keeps these out of every later commit here, in the repository's own list, which is never shared. */
async function exclude(commonDir: string, leftOut: readonly LeftOut[]): Promise<void> {
  if (leftOut.length === 0) return;
  const file = path.join(commonDir, "info", "exclude");
  const had = await readFile(file, "utf8").catch(() => "");
  const known = new Set(had.split(/\r?\n/));
  const lines = leftOut.map((l) => excludeLine(l.path)).filter((l) => !known.has(l));
  if (lines.length === 0) return;
  await mkdir(path.dirname(file), { recursive: true });
  const start = had === "" || had.endsWith("\n") ? had : `${had}\n`;
  const why =
    "# Left out of the first commit by Mythra Code: secrets, very large files, repositories";
  await writeFile(file, `${start}${why}\n${lines.join("\n")}\n`);
}

/** Every file Git would take from `cwd`; a repository inside is one entry ending in `/`. */
async function candidates(git: Git, cwd: string): Promise<string[]> {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const { stdout } = await git.run(args, { cwd, maxOutputBytes: 256 * 1024 * 1024 });
  return [...new Set(stdout.toString("utf8").split("\0").filter(Boolean))];
}

/** The secrets the `.gitignore` Mythra just wrote keeps out: the user hasn't heard of those either. */
async function ignoredSecrets(git: Git, cwd: string): Promise<LeftOut[]> {
  // `--directory`: an ignored folder is one entry, so `node_modules` isn't walked.
  const args = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"];
  const { stdout } = await git.run(args, { cwd });
  return stdout
    .toString("utf8")
    .split("\0")
    .filter((f) => f !== "" && !f.endsWith("/") && looksSecret(f))
    .map((f) => ({ path: f, reason: "secret" }));
}

// quirk: GIT-044
/**
 * Commits what's in `cwd`, the top of a repository without a commit, with the identity Git finds, or
 * else `who`. A `.gitignore` is written first when there's none. Runs no hook and never moves a branch
 * that has a commit.
 */
export async function commitFirstFiles(
  git: Git,
  cwd: string,
  o: { message: string; who?: GitIdentity | null; limits?: typeof FIRST_COMMIT_LIMITS },
): Promise<FirstFiles> {
  const loc = await locateHead(git, cwd);
  if (loc.head !== null) throw new GitError("invalid", "The repository already has a commit");
  const limits = o.limits ?? FIRST_COMMIT_LIMITS;
  const wroteIgnore = await writeFile(path.join(cwd, ".gitignore"), DEFAULT_IGNORE, {
    flag: "wx",
  }).then(
    () => true,
    (err: NodeJS.ErrnoException) => {
      if (err.code === "EEXIST") return false;
      throw err;
    },
  );
  const all = await candidates(git, cwd);
  const nothing = { commit: null, files: 0, leftOut: [], wroteIgnore };
  if (all.length > limits.files) return nothing;
  const sorted = await sortFiles(cwd, all);
  if (sorted.bytes > limits.bytes) return nothing;
  await exclude(loc.commonDir, sorted.leftOut);
  const { take, leftOut: keys } = await withoutSecretText(git, cwd, sorted.take);
  await exclude(loc.commonDir, keys);
  // Built from nothing, so that what the user had staged can't bring back a file that's left out.
  await git.run(["read-tree", "--empty"], { cwd });
  if (take.length > 0) await addAll(git, { cwd, env: {}, sparse: false, paths: take });
  const tree = await git.text(["write-tree"], { cwd });
  const commit = await makeFirstCommit(git, cwd, o.message, { tree, who: o.who ?? null });
  const ignored = wroteIgnore ? await ignoredSecrets(git, cwd) : [];
  const leftOut = [...ignored, ...sorted.leftOut, ...keys];
  return { commit, files: take.length, leftOut, wroteIgnore };
}
