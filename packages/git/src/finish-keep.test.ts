// Finishing a Keep whose index update was blocked: what was staged or committed since is never overwritten.
import { afterAll, expect, it } from "vitest";
import { finishKeep } from "./finish-keep.ts";
import { createGit } from "./run.ts";
import { makeRepo, removeTempDirs } from "./test-repo.ts";

afterAll(removeTempDirs);

it("sets only the kept files nobody staged or committed since, and nothing once HEAD left the commit", async () => {
  const git = createGit();
  const repo = makeRepo();
  for (const f of ["kept.txt", "staged.txt", "again.txt", "other.txt"]) repo.write(f, "before\n");
  const parent = repo.commitAll("base");
  for (const f of ["kept.txt", "staged.txt", "again.txt", "new.txt"]) repo.write(f, "kept\n");
  const commit = repo.commitAll("keep");
  // As a blocked Keep leaves it: HEAD at the commit, the index as it was before.
  repo.git(["read-tree", parent]);
  const o = { commit, parent, staged: "as it was then" };

  repo.write("staged.txt", "the user's\n");
  repo.write("other.txt", "the user's\n");
  repo.git(["add", "staged.txt", "other.txt"]);
  repo.write("again.txt", "committed since\n");
  repo.git(["commit", "-q", "--no-verify", "-m", "later", "--only", "again.txt"]);
  const staged = () => repo.git(["diff", "--cached", "--name-status"]);
  expect(staged()).toBe("M\tkept.txt\nD\tnew.txt\nM\tother.txt\nM\tstaged.txt");

  expect(await finishKeep(git, repo.dir, o)).toEqual({ as: "done", left: 1 });
  expect(staged()).toBe("M\tother.txt\nM\tstaged.txt");
  expect(repo.git(["show", ":staged.txt"])).toBe("the user's");

  repo.git(["update-ref", "HEAD", parent]);
  const before = repo.git(["ls-files", "-s"]);
  expect(await finishKeep(git, repo.dir, o)).toEqual({ as: "moved" });
  expect(repo.git(["ls-files", "-s"])).toBe(before);
});
