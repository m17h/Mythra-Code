import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DisposableTrees, type PinnedTree } from "./disposable.ts";
import { createGit } from "./run.ts";
import { captureSnapshot } from "./snapshots.ts";
import { makeRepo, removeTempDirs, type TestRepo, tempDir } from "./test-repo.ts";
import { tipOf } from "./testing/repo-template.ts";

const git = createGit();
afterAll(removeTempDirs);

/** A repository whose pinned tree isn't its HEAD: one file edited, one added, never committed. */
async function pinned(): Promise<{ repo: TestRepo; at: PinnedTree }> {
  const repo = makeRepo();
  repo.write("app.js", "old\n");
  const head = repo.commitAll("start");
  repo.write("app.js", "new\n");
  repo.write("tests/app.test.js", "check\n");
  const { tree } = await captureSnapshot(git, repo.dir);
  repo.write("app.js", "later\n");
  return { repo, at: { repo: repo.dir, head, tree } };
}

const worktrees = (repo: TestRepo) => repo.git(["worktree", "list"]).split("\n").length;

describe("disposable trees", () => {
  it("holds exactly the pinned tree, and leaves nothing after a success or a failure", async () => {
    const { repo, at } = await pinned();
    const installed = repo.write("node_modules/dep/index.js", "1\n");
    const root = path.join(tempDir(), "trees");
    const trees = new DisposableTrees(git, root);
    const seen = await trees.use(at, async (dir) => {
      // A setup command may share the project's install through a junction, and builds leave files.
      symlinkSync(path.join(repo.dir, "node_modules"), path.join(dir, "node_modules"), "junction");
      writeFileSync(path.join(dir, "built.txt"), "x");
      const read = (rel: string) => readFileSync(path.join(dir, rel), "utf8");
      return [read("app.js"), read("tests/app.test.js"), tipOf(dir)];
    });
    expect(seen).toEqual(["new\n", "check\n", at.head]);
    const boom = trees.use(at, async () => Promise.reject(new Error("the check broke")));
    await expect(boom).rejects.toThrow("the check broke");
    const gone = trees.use({ ...at, tree: "0".repeat(40) }, async () => "never runs");
    await expect(gone).rejects.toThrow();

    expect(readdirSync(root)).toEqual([]);
    expect(worktrees(repo)).toBe(1);
    expect(repo.git(["branch", "--list"])).toBe("* main");
    // quirk: GIT-031
    expect(existsSync(installed)).toBe(true);
    expect(repo.read("app.js")).toBe("later\n");
  });

  it("removes what a crash left behind at the next start, and nothing that's in use", async () => {
    const { repo, at } = await pinned();
    const root = path.join(tempDir(), "trees");
    // The engine dies while a check runs: its tree is never handed back.
    await new Promise<void>((started) => {
      void new DisposableTrees(git, root).use(at, () => {
        started();
        return new Promise(() => {});
      });
    });
    expect(worktrees(repo)).toBe(2);

    const next = new DisposableTrees(git, root);
    await next.use(at, async (dir) => {
      expect(await next.sweep()).toEqual([]);
      expect(existsSync(path.join(dir, "app.js"))).toBe(true);
      expect(worktrees(repo)).toBe(2);
    });
    expect(readdirSync(root)).toEqual([]);
    expect(worktrees(repo)).toBe(1);
  });
});
