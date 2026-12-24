// Where a checkout is and what HEAD has are read from files once Git has answered (known-repo.ts).
// What's guarded: whatever moves HEAD or replaces the repository from outside is seen at once, as
// Git itself would say it, and it's worth it: no process while nothing changed.
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { locateHead, locateRepo } from "./repo.ts";
import { createGit, type Git } from "./run.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";

afterEach(removeTempDirs);

it("sees every move of HEAD and a repository put in another's place, and starts Git only for news", async () => {
  const repo = makeRepo();
  const { dir } = repo;
  const inner = createGit();
  let runs = 0;
  const git: Git = {
    run: (args, o) => {
      runs++;
      return inner.run(args, o);
    },
    text: async (args, o) => (await git.run(args, o)).stdout.toString("utf8").replace(/\n$/, ""),
  };
  const look = async () => {
    runs = 0;
    const { head, headTree, branch } = await locateHead(git, dir);
    return { head, headTree, branch, runs };
  };
  const at = (rev: string) => ({
    head: repo.git(["rev-parse", rev]),
    headTree: repo.git(["rev-parse", `${rev}^{tree}`]),
  });
  const main = "refs/heads/main";

  expect(await look()).toEqual({ head: null, headTree: null, branch: main, runs: 1 });
  expect((await look()).runs).toBe(0);

  repo.write("a.txt", "one\n");
  repo.commitAll("one");
  const one = at("HEAD");
  expect(await look()).toEqual({ ...one, branch: main, runs: 0 });
  repo.write("a.txt", "two\n");
  repo.commitAll("two");
  const two = at("HEAD");
  expect(await look()).toEqual({ ...two, branch: main, runs: 0 });
  // A commit without a file of its own is one only Git can read, once.
  repo.git(["commit", "-q", "--allow-empty", "-m", "three"]);
  repo.git(["repack", "-adq"]);
  const three = at("HEAD");
  expect(await look()).toEqual({ ...three, branch: main, runs: 1 });
  expect(await look()).toEqual({ ...three, branch: main, runs: 0 });

  // Back to a commit it knows, detached, and on a branch that is only in `packed-refs`.
  repo.git(["checkout", "-q", "--detach", one.head]);
  expect(await look()).toEqual({ ...one, branch: null, runs: 0 });
  repo.git(["checkout", "-q", "-b", "side/x"]);
  repo.git(["pack-refs", "--all"]);
  expect(await look()).toEqual({ ...one, branch: "refs/heads/side/x", runs: 0 });
  // The packed one is out of date as soon as the branch has a file of its own again.
  repo.git(["reset", "-q", "--hard", two.head]);
  expect(await look()).toEqual({ ...two, branch: "refs/heads/side/x", runs: 0 });

  // The folder becomes a worktree of another repository, whose commits aren't these.
  const other = makeRepo();
  other.write("b.txt", "other\n");
  const there = other.commitAll("other");
  rmSync(dir, { recursive: true });
  other.git(["worktree", "add", "-q", "--detach", dir]);
  expect((await look()).head).toBe(there);
  expect((await locateRepo(git, dir)).commonDir).toBe(path.join(other.dir, ".git"));

  // And then no repository at all.
  runs = 0;
  rmSync(dir, { recursive: true });
  mkdirSync(dir);
  await expect(locateHead(git, dir)).rejects.toMatchObject({ code: "not-a-repo" });
  await expect(locateRepo(git, tempDir())).rejects.toMatchObject({ code: "not-a-repo" });
  // Nothing there or above could be one: no process says so. A broken `.git` is for Git to judge.
  expect(runs).toBe(0);
  mkdirSync(path.join(dir, ".git", "sub"), { recursive: true });
  mkdirSync(path.join(dir, "inside"));
  await expect(locateRepo(git, path.join(dir, "inside"))).rejects.toMatchObject({
    code: "not-a-repo",
  });
  expect(runs).toBe(1);
});
