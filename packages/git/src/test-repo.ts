// Temporary repositories for this package's tests. Not exported from the package.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitChildEnv } from "./run.ts";
import { initRepo } from "./testing/repo-template.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

export interface TestRepo {
  dir: string;
  /** Run git in `cwd` (default the repo) and return stdout without its trailing newline. */
  git(args: string[], cwd?: string): string;
  write(rel: string, content: string | Uint8Array): string;
  read(rel: string): string;
  commitAll(message: string): string;
}

const cleanups: string[] = [];

export function tempDir(prefix = "mythra-git-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of cleanups.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function makeRepo(): TestRepo {
  const dir = path.join(tempDir(), "repo");
  mkdirSync(dir);
  initRepo(dir, { commit: false, identity: false });
  return repoAt(dir);
}

/**
 * For the tests of a file that start from the same history: `build` makes it once, and each call gives a
 * repository of its own like it. Git makes the first; the others are copies, which start no process.
 */
export function repoLike<T>(build: (repo: TestRepo) => T): () => { repo: TestRepo; built: T } {
  let made: { dir: string; built: T } | null = null;
  return () => {
    if (!made) {
      const repo = makeRepo();
      made = { dir: repo.dir, built: build(repo) };
    }
    const dir = path.join(tempDir(), "repo");
    cpSync(made.dir, dir, { recursive: true });
    return { repo: repoAt(dir), built: made.built };
  };
}

function repoAt(dir: string): TestRepo {
  const git = (args: string[], cwd = dir) =>
    execFileSync("git", ["-c", "core.longpaths=true", "-c", "commit.gpgSign=false", ...args], {
      cwd,
      env: gitChildEnv(process.env, IDENTITY),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).replace(/\n$/, "");
  const write = (rel: string, content: string | Uint8Array) => {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  };
  return {
    dir,
    git,
    write,
    read: (rel) => readFileSync(path.join(dir, rel), "utf8"),
    commitAll(message) {
      git(["add", "-A"]);
      git(["commit", "-q", "--no-verify", "-m", message]);
      // Read, not asked for: it's one process less for every commit.
      const head = readFileSync(path.join(dir, ".git", "HEAD"), "utf8").trim();
      const ref = /^ref: (.+)$/.exec(head)?.[1];
      return ref ? readFileSync(path.join(dir, ".git", ref), "utf8").trim() : head;
    },
  };
}
