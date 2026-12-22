// Temporary repositories for this package's tests. Not exported from the package.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitChildEnv } from "./run.ts";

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
  git(["init", "-q", "--template=", "-b", "main"]);
  // Written directly: `git config` would be one more process to start.
  appendFileSync(path.join(dir, ".git", "config"), "[core]\n\tautocrlf = false\n");
  return {
    dir,
    git,
    write,
    read: (rel) => readFileSync(path.join(dir, rel), "utf8"),
    commitAll(message) {
      git(["add", "-A"]);
      git(["commit", "-q", "--no-verify", "-m", message]);
      return git(["rev-parse", "HEAD"]);
    },
  };
}
