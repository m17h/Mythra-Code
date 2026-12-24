import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { locateHead } from "./repo.ts";
import { restorePaths } from "./restore-paths.ts";
import { createGit } from "./run.ts";
import { captureTrees } from "./snapshots.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";
import { tipOf } from "./testing/repo-template.ts";

const git = createGit();
afterAll(removeTempDirs);

async function treeOf(dir: string): Promise<string> {
  return (await captureTrees(git, await locateHead(git, dir))).tree;
}

describe("restorePaths", () => {
  it("puts listed paths back in place and leaves HEAD, the index and every other file alone", async () => {
    const repo = makeRepo();
    repo.write(".gitignore", "*.log\n");
    repo.write("a.txt", "a\n");
    repo.write("gone.txt", "g\n");
    repo.write("keep.txt", "k\n");
    const head = repo.commitAll("init");
    const before = await treeOf(repo.dir);
    // The turn: an edit, a deletion and a new file in a new folder.
    repo.write("a.txt", "a changed\n");
    rmSync(path.join(repo.dir, "gone.txt"));
    repo.write("new/added.txt", "n\n");
    // Not the turn's: a manual edit, an ignored file and something staged.
    repo.write("keep.txt", "k manual\n");
    repo.write("build.log", "ignored\n");
    repo.git(["add", "a.txt"]);
    const staged = repo.git(["ls-files", "-s"]);
    const safety = await treeOf(repo.dir);

    const r = await restorePaths(git, repo.dir, {
      from: safety,
      to: before,
      paths: ["a.txt", "gone.txt", "new/added.txt"],
    });

    expect(repo.read("a.txt")).toBe("a\n");
    expect(repo.read("gone.txt")).toBe("g\n");
    expect(existsSync(path.join(repo.dir, "new"))).toBe(false);
    expect(repo.read("keep.txt")).toBe("k manual\n");
    expect(repo.read("build.log")).toBe("ignored\n");
    expect(repo.git(["ls-files", "-s"])).toBe(staged);
    expect(tipOf(repo.dir)).toBe(head);
    expect(r.tree).toBe(await treeOf(repo.dir));
    expect(r.changes.map((c) => `${c.status} ${c.path}`).sort()).toEqual([
      "added gone.txt",
      "deleted new/added.txt",
      "modified a.txt",
    ]);
  });

  // quirk: GIT-055
  it("leaves no file listed as modified because its line endings came back as Git writes them", async () => {
    const repo = makeRepo();
    repo.git(["config", "core.autocrlf", "true"]);
    repo.write("a.txt", "a\n");
    repo.write("b.txt", "b\n");
    repo.commitAll("init");
    const before = await treeOf(repo.dir);
    repo.write("a.txt", "the turn's\n");
    repo.write("b.txt", "the turn's\n");
    repo.git(["add", "b.txt"]);
    const paths = ["a.txt", "b.txt"];
    // quirk: GIT-024
    // Git then refuses to add a file whose line endings it would change.
    appendFileSync(path.join(repo.dir, ".git", "config"), "[core]\n\tsafecrlf = true\n");
    await restorePaths(git, repo.dir, { from: await treeOf(repo.dir), to: before, paths });
    expect(repo.read("a.txt")).toBe("a\r\n");
    // What was staged stays staged.
    expect(repo.git(["status", "--porcelain"])).toBe("MM b.txt");
  });

  // quirk: GIT-011
  it("refuses, writing nothing, when a listed file changed after the safety tree", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    const before = await treeOf(repo.dir);
    repo.write("a.txt", "the turn\n");
    const safety = await treeOf(repo.dir);
    repo.write("a.txt", "saved by an editor since\n");

    const err = await restorePaths(git, repo.dir, { from: safety, to: before, paths: ["a.txt"] })
      .then(() => null)
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "dirty" });
    expect(repo.read("a.txt")).toBe("saved by an editor since\n");
  });

  // quirk: GIT-011
  it("never deletes an ignored file in a folder that stands where a file goes back", async () => {
    const repo = makeRepo();
    repo.write(".gitignore", "*.log\n");
    repo.write("x", "a file\n");
    repo.commitAll("init");
    const before = await treeOf(repo.dir);
    // The turn turned the file into a folder; a build then left an ignored file in it.
    rmSync(path.join(repo.dir, "x"));
    repo.write("x/made.txt", "made\n");
    const safety = await treeOf(repo.dir);
    repo.write("x/cache.log", "ignored\n");
    const paths = ["x", "x/made.txt"];

    const err = await restorePaths(git, repo.dir, { from: safety, to: before, paths })
      .then(() => null)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid" });
    expect(readdirSync(path.join(repo.dir, "x")).sort()).toEqual(["cache.log", "made.txt"]);

    // With the folder holding only the turn's file, the file comes back in its place.
    rmSync(path.join(repo.dir, "x", "cache.log"));
    await restorePaths(git, repo.dir, { from: safety, to: before, paths });
    expect(repo.read("x")).toBe("a file\n");
  });

  // quirk: GIT-011
  it("won't write through a link standing where a folder goes back", async () => {
    const repo = makeRepo();
    repo.write("lib/a.txt", "a\n");
    repo.commitAll("init");
    const before = await treeOf(repo.dir);
    rmSync(path.join(repo.dir, "lib"), { recursive: true });
    const safety = await treeOf(repo.dir);
    const outside = tempDir("mythra-outside-");
    mkdirSync(outside, { recursive: true });
    symlinkSync(
      outside,
      path.join(repo.dir, "lib"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const err = await restorePaths(git, repo.dir, {
      from: safety,
      to: before,
      paths: ["lib/a.txt"],
    })
      .then(() => null)
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "invalid" });
    expect(readdirSync(outside)).toEqual([]);
  });
});
