// A bare repository of Mythra's own for one network command. It uses the user's objects and has a copy of
// their refs, but none of their repository's config or hooks: the command's config is what was read
// before, on the command itself. So nothing that's written to `.git/config` meanwhile counts.
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { FETCH_REF_PREFIX } from "./fetch-refs.ts";
import { configEnv } from "./git-config-env.ts";
import type { Entry } from "./network-config.ts";
import { locateHead } from "./repo.ts";
import type { Env, Git } from "./run.ts";
import { withScratch } from "./scratch.ts";

export interface PrivateRepo {
  cwd: string;
  /** For the command: where it works, and that no config file but this repository's is read. */
  env: Env;
  /** Settings it needs whatever else is set. */
  entries: Entry[];
}

export interface PrivateOptions {
  cwd: string;
  timeoutMs: number;
  /** Not needed by a command that only asks the remote. */
  refs: boolean;
  /** `extensions.partialClone` and `lfs.storage` of the user's repository. */
  partialClone: string | null;
  lfsStorage: string | null;
}

const quoted = (v: string) => `"${v.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"`;

// quirk: GIT-053
/** Runs `task` with one, and brings the refs it wrote back: where the remote's branches are. */
export async function inPrivateRepo<T>(
  git: Git,
  o: PrivateOptions,
  task: (repo: PrivateRepo) => Promise<T>,
): Promise<T> {
  const real = await locateHead(git, o.cwd);
  const { root, commonDir } = real;
  const objects = path.join(commonDir, "objects");
  return withScratch(async (dir) => {
    const extensions = [`objectformat = ${real.objectFormat}`];
    if (o.partialClone) extensions.push(`partialclone = ${quoted(o.partialClone)}`);
    const config = `[core]\n\trepositoryformatversion = 1\n\tbare = true\n[extensions]\n\t${extensions.join("\n\t")}\n`;
    await mkdir(path.join(dir, "refs"));
    await Promise.all([
      writeFile(path.join(dir, "config"), config),
      writeFile(path.join(dir, "gitconfig"), ""),
      // Git LFS reads the commit's `.lfsconfig` through HEAD.
      writeFile(path.join(dir, "HEAD"), `${real.head ?? "ref: refs/heads/none"}\n`),
      copyFile(path.join(commonDir, "shallow"), path.join(dir, "shallow")).catch(notThere),
      o.refs ? copyRefs(git, root, dir, o.timeoutMs) : null,
    ]);
    const done = await task({
      cwd: root,
      env: {
        GIT_DIR: dir,
        GIT_OBJECT_DIRECTORY: objects,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: path.join(dir, "gitconfig"),
      },
      entries: [
        ["core.hooksPath", "/dev/null"],
        // This repository knows few of the user's refs: collecting garbage from here would delete commits.
        ["maintenance.auto", "false"],
        ["gc.auto", "0"],
        ["fetch.writeCommitGraph", "false"],
        ["lfs.storage", path.resolve(commonDir, o.lfsStorage ?? "lfs")],
      ],
    });
    if (o.refs) await bringBack(git, root, dir);
    return done;
  }, git.trust?.dir);
}

function notThere(err: NodeJS.ErrnoException): void {
  if (err.code !== "ENOENT") throw err;
}

/** What the user's repository has already, so that a fetch gets only what's new. */
async function copyRefs(git: Git, cwd: string, dir: string, timeoutMs: number): Promise<void> {
  const format = "--format=%(objectname) %(refname)";
  const args = ["for-each-ref", format, "refs/heads", "refs/remotes"];
  const { stdout } = await git.run(args, { cwd, timeoutMs });
  await writeFile(path.join(dir, "packed-refs"), stdout);
}

/** A ref the command wrote is a file of its own; those it was given are in `packed-refs`. */
async function bringBack(git: Git, cwd: string, dir: string): Promise<void> {
  const files = await readdir(path.join(dir, "refs"), { recursive: true, withFileTypes: true });
  for (const f of files) {
    if (!f.isFile()) continue;
    const file = path.join(f.parentPath, f.name);
    const ref = path.relative(dir, file).split(path.sep).join("/");
    const mine = ref.startsWith(FETCH_REF_PREFIX);
    const oid = (await readFile(file, "utf8")).trim();
    if (!(mine || ref.startsWith("refs/remotes/")) || !/^[0-9a-f]{40,64}$/.test(oid)) continue;
    await git.run(["update-ref", "-m", "mythra: from the remote", ref, oid], {
      cwd,
      env: configEnv([["core.hooksPath", "/dev/null"]]),
      // Where the remote's branch is may stay unknown here; what was fetched may not.
      okCodes: mine ? [0] : [0, 1, 128],
    });
  }
}
