import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isGitError } from "./errors.ts";
import { locateRepo, readStatus } from "./repo.ts";
import { createGit, gitChildEnv, gitProgram } from "./run.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";

afterAll(removeTempDirs);

describe("git runner", () => {
  // quirk: GIT-003
  it("ignores an inherited GIT_DIR that points at another repository", async () => {
    const mine = makeRepo();
    const other = makeRepo();
    const git = createGit({ env: { ...process.env, GIT_DIR: path.join(other.dir, ".git") } });
    const loc = await locateRepo(git, mine.dir);
    expect(loc.gitDir).toBe(path.join(mine.dir, ".git"));
  });

  // quirk: GIT-002
  it("never runs a repository's fsmonitor program on a read", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    const marker = path.join(repo.dir, "..", "fsmonitor-ran");
    const hook = repo.write(
      "../fsmon.sh",
      `#!/bin/sh\necho ran > "${marker.replaceAll("\\", "/")}"\n`,
    );
    chmodSync(hook, 0o755);
    repo.git(["config", "core.fsmonitor", hook.replaceAll("\\", "/")]);
    await readStatus(createGit(), repo.dir);
    expect(existsSync(marker)).toBe(false);
    // Control: plain git does run it, so the assertion above means something.
    execFileSync("git", ["status", "--porcelain"], {
      cwd: repo.dir,
      env: gitChildEnv(process.env),
      stdio: "ignore",
    });
    expect(existsSync(marker)).toBe(true);
  });

  // quirk: GIT-027
  it("starts Git itself, not the launcher that Git for Windows puts on the PATH", () => {
    const root = tempDir();
    const install = (...dir: string[]) => {
      const bin = path.join(root, ...dir);
      mkdirSync(bin, { recursive: true });
      writeFileSync(path.join(bin, "git.exe"), "");
      return bin;
    };
    const launcher = install("Git", "cmd");
    const real = install("Git", "mingw64", "bin");
    const other = install("other");
    const program = (...dirs: string[]) => gitProgram({ Path: dirs.join(";") }, "win32");
    expect(program(path.join(root, "none"), launcher, other)).toBe(path.join(real, "git.exe"));
    expect(program("", `"${launcher}"`)).toBe(path.join(real, "git.exe"));
    // Another Git before it on the PATH is the one that runs, as in a terminal.
    expect(program(other, launcher)).toBe("git");
    expect(program(real, launcher)).toBe("git");
    expect(gitProgram({ PATH: launcher }, "darwin")).toBe("git");
  });

  // quirk: PLATFORM-106
  it("doesn't take what Finder leaves in a folder for a change, and keeps the user's own ignore file", async () => {
    const repo = makeRepo();
    const own = path.join(tempDir(), "own-ignore");
    writeFileSync(own, "*.tmp\n");
    repo.git(["config", "core.excludesFile", own.replaceAll("\\", "/")]);
    for (const file of [".DS_Store", "src/.DS_Store", "a.tmp", "b.log", "c.txt"])
      repo.write(file, "x");
    const git = createGit({ platform: "darwin" });
    const seen = async () => (await readStatus(git, repo.dir)).map((e) => e.path);
    expect(await seen()).toEqual(["b.log", "c.txt"]);
    // Changed while the engine runs.
    writeFileSync(own, "*.tmp\n*.log\n!.DS_Store\n");
    expect(await seen()).toEqual([".DS_Store", "c.txt", "src/.DS_Store"]);
    // One named from the project's own folder.
    repo.write(".git/own-ignore", "c.txt\n*.tmp\n");
    const config = path.join(repo.dir, ".git", "config");
    appendFileSync(config, "[core]\n\texcludesFile = .git/own-ignore\n");
    const anew = await readStatus(createGit({ platform: "darwin" }), repo.dir);
    expect(anew.map((e) => e.path)).toEqual(["b.log"]);
  });

  // quirk: PLATFORM-006
  it("refuses a command line Windows can't start, without spawning", async () => {
    const e = await createGit()
      .run(["status", "x".repeat(40_000)], { cwd: process.cwd() })
      .catch((err: unknown) => err);
    expect(isGitError(e, "argv-too-long")).toBe(true);
  });
});
