// Repositories for tests, for this package and the ones above it (`@mythra/git/testing`). A test
// drives real Git, but how its repository came to be is the same every time: `init`, `add` and
// `commit` are four processes, a fifth of a second. So each worker makes an empty repository with Git once
// and writes its `.git` folder out again for the next test, and the first commit takes no Git (`first-commit.ts`)
// unless it holds something only Git can judge.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { rememberLocation } from "../known-repo.ts";
import { normalizePath } from "../paths.ts";
import { writeFirstCommit } from "./first-commit.ts";

/** Files by path; null is a folder, which Git may need even when it's empty. */
type Folder = Map<string, Buffer | null>;

// On `globalThis`, because the modules are fresh in every test file (vitest.setup.ts).
const KEY = Symbol.for("mythra.repoTemplates");
const store = globalThis as { [KEY]?: Map<string, Folder> };
store[KEY] ??= new Map();
const templates = store[KEY];

function readFolder(dir: string): Folder {
  return new Map(
    readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => {
      const path = join(e.parentPath, e.name);
      return [relative(dir, path), e.isDirectory() ? null : readFileSync(path)];
    }),
  );
}

function writeFolder(dir: string, files: Folder): void {
  mkdirSync(dir);
  // A folder comes before what's in it.
  for (const [path, content] of files) {
    if (content === null) mkdirSync(join(dir, path));
    else writeFileSync(join(dir, path), content);
  }
}

/** `dir` becomes the repository `make` makes of it. `key` names everything that differs between two. */
function fromTemplate(dir: string, key: string, make: () => void): void {
  const gitDir = join(dir, ".git");
  const made = templates.get(key);
  if (made) writeFolder(gitDir, made);
  else {
    make();
    templates.set(key, readFolder(gitDir));
  }
}

/** `git commit` starts `git maintenance` each time otherwise. */
const QUIET = "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n";

export const WHO = "Test <test@example.invalid>";
const IDENTITY = `[user]
	email = test@example.invalid
	name = Test
[commit]
	gpgsign = false
`;

/** For `config`: what `git lfs install --local` writes there. Running it takes a second, and adds hooks. */
export const LFS_FILTER =
  '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n';

export interface InitOptions {
  /**
   * False: the engine has to ask Git where this repository is, as it does once for every folder. It's a
   * process per test otherwise, for what this file knows; `known-repo.test.ts` has the asking.
   */
  known?: boolean;
  /** Whether `main` holds one commit of the files already there (the default), or none yet. */
  commit?: boolean;
  /** Whether its config says who commits, the default. */
  identity?: boolean;
  /** Appended to the repository's config: each `git config` would be one more process to start. */
  config?: string;
}

function remember(dir: string): void {
  const root = normalizePath(dir);
  // Git gives the long, real spelling.
  if (realpathSync.native(root) !== root) return;
  const gitDir = join(root, ".git");
  const own = { root, gitDir, commonDir: gitDir, indexFile: join(gitDir, "index") };
  // Its config may still change: then this is forgotten, as in the app.
  void rememberLocation(root, { ...own, objectFormat: "sha1" });
}

/** Makes `dir` a repository on `main`. */
export function initRepo(dir: string, o: InitOptions = {}): void {
  const config = `${o.identity === false ? "" : IDENTITY}${QUIET}${o.config ?? "[core]\n\tautocrlf = false\n"}`;
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      stdio: "pipe",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
  fromTemplate(dir, config, () => {
    git("init", "-q", "--template=", "-b", "main");
    appendFileSync(join(dir, ".git", "config"), config);
  });
  const own = o.identity !== false;
  if (o.commit !== false && !(own && writeFirstCommit(dir, WHO, "init"))) {
    git("add", ".");
    git("commit", "-q", "-m", "init");
  }
  if (o.known !== false) remember(dir);
}

/** Runs Git in `cwd` as the test's own user, never with the PC's settings; its output, trimmed. */
export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();

/** The commit a branch is at (HEAD's when none is named). Read, not asked for: it's one process less. */
export function tipOf(dir: string, branch?: string): string {
  const ref = branch ? `refs/heads/${branch}` : "HEAD";
  let gitDir = join(dir, ".git");
  if (!existsSync(gitDir))
    gitDir = dir; // A bare one.
  else if (statSync(gitDir).isFile()) {
    // A worktree's own folder has its HEAD, and its repository's has the branches.
    gitDir = resolve(dir, readFileSync(gitDir, "utf8").replace("gitdir:", "").trim());
  }
  const shared = join(gitDir, "commondir");
  const common = existsSync(shared) ? resolve(gitDir, readFileSync(shared, "utf8").trim()) : gitDir;
  const found = [join(gitDir, ref), join(common, ref)].find((file) => existsSync(file));
  const text = found ? readFileSync(found, "utf8").trim() : "";
  const at = /^ref: refs\/heads\/(.+)$/.exec(text)?.[1];
  if (at) return tipOf(dir, at);
  // Packed, or not there: Git knows.
  return text || git(dir, "rev-parse", ref);
}
