// A push whose Git LFS files can't go up pushes nothing (GIT-041). Needs `git lfs`; the uploads and a
// clone over HTTP are in apps/engine/src/github/network.test.ts.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { pushBranch } from "./remote.ts";
import { createGit } from "./run.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";

afterEach(removeTempDirs);

const hasLfs = spawnSync("git", ["lfs", "version"], { windowsHide: true }).status === 0;

// quirk: GIT-041
it.skipIf(!hasLfs)("pushes nothing when a Git LFS file of the commit is missing", async () => {
  const repo = makeRepo();
  const bare = tempDir();
  repo.git(["init", "-q", "--bare", "-b", "main", bare]);
  repo.git(["remote", "add", "origin", bare]);
  repo.git(["lfs", "install", "--local"]);
  repo.write(".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  const file = repo.write("picture.bin", "a large file\n");
  const commit = repo.commitAll("Add a picture");
  rmSync(file);
  rmSync(path.join(repo.dir, ".git/lfs/objects"), { recursive: true });
  const to = { remote: "origin", branch: "main", commit, expected: null };
  await expect(pushBranch(createGit(), repo.dir, to)).rejects.toMatchObject({
    code: "lfs-failed",
    message: expect.stringContaining("nothing was pushed"),
  });
  expect(repo.git(["for-each-ref"], bare)).toBe("");
});
