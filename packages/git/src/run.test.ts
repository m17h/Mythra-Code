import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isGitError } from "./errors.ts";
import { locateRepo, readStatus } from "./repo.ts";
import { createGit, gitChildEnv } from "./run.ts";
import { makeRepo, removeTempDirs } from "./test-repo.ts";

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

  // quirk: PLATFORM-006
  it("refuses a command line Windows can't start, without spawning", async () => {
    const e = await createGit()
      .run(["status", "x".repeat(40_000)], { cwd: process.cwd() })
      .catch((err: unknown) => err);
    expect(isGitError(e, "argv-too-long")).toBe(true);
  });
});
