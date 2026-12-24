import { renameSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { diffTrees, filePatch, filePatches } from "./diffs.ts";
import { createGit } from "./run.ts";
import { captureSnapshot, type Snapshot } from "./snapshots.ts";
import { makeRepo, removeTempDirs, type TestRepo } from "./test-repo.ts";

const git = createGit();
let repo: TestRepo;
let base: string;
let s1: Snapshot;
let s2: Snapshot;
const lines = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => `${tag} ${i}\n`).join("");

beforeAll(async () => {
  repo = makeRepo();
  repo.write("a.txt", "one\ntwo\nthree\n");
  repo.write("img.bin", Buffer.from([0, 1, 2, 3, 0, 255]));
  repo.write("old-name.txt", lines(20, "moved"));
  base = repo.commitAll("init");
  // Turn 1: edit a tracked file, add an untracked one.
  repo.write("a.txt", "one\nTWO\nthree\n");
  repo.write("u.txt", "untracked\n");
  s1 = await captureSnapshot(git, repo.dir);
  // Turn 2: rename, change a binary, add a large file.
  renameSync(path.join(repo.dir, "old-name.txt"), path.join(repo.dir, "new-name.txt"));
  repo.write("img.bin", Buffer.from([0, 9, 9, 9, 0, 255]));
  repo.write("large.txt", lines(200, "big"));
  s2 = await captureSnapshot(git, repo.dir);
});
afterAll(removeTempDirs);

describe("diffs", () => {
  it("reports one turn's changes between two snapshots", async () => {
    const d = await diffTrees(git, repo.dir, s1.tree, s2.tree, {
      largeFileBytes: 1000,
      untrackedIn: s2.indexTree,
    });
    const byPath = new Map(d.files.map((f) => [f.path, f]));
    expect([...byPath.keys()].sort()).toEqual(["img.bin", "large.txt", "new-name.txt"]);
    expect(byPath.get("new-name.txt")).toMatchObject({
      status: "renamed",
      oldPath: "old-name.txt",
      additions: 0,
      deletions: 0,
    });
    expect(byPath.get("img.bin")).toMatchObject({
      status: "modified",
      binary: true,
      additions: null,
    });
    expect(byPath.get("large.txt")).toMatchObject({
      status: "added",
      large: true,
      untracked: true,
    });
    expect(d.additions).toBe(200);
    expect(d.binaryFiles).toBe(1);
  });

  it("reports the cumulative diff against the base, with stats and limits", async () => {
    const d = await diffTrees(git, repo.dir, base, s2.tree, { untrackedIn: s2.indexTree });
    const a = d.files.find((f) => f.path === "a.txt");
    expect(a).toMatchObject({ status: "modified", additions: 1, deletions: 1, untracked: false });
    expect(d.files.find((f) => f.path === "u.txt")?.untracked).toBe(true);
    expect(d.totalFiles).toBe(5);

    const capped = await diffTrees(git, repo.dir, base, s2.tree, {
      maxFiles: 2,
      untrackedIn: null,
    });
    expect(capped.files).toHaveLength(2);
    expect(capped).toMatchObject({ truncated: true, totalFiles: 5, additions: d.additions });
  });

  it("returns one file's patch, cut at the byte limit", async () => {
    const p = await filePatch(git, repo.dir, base, s2.tree, "a.txt");
    expect(p.patch).toContain("-two\n+TWO\n");
    expect(p.truncated).toBe(false);
    const cut = await filePatch(git, repo.dir, s1.tree, s2.tree, "large.txt", { maxBytes: 300 });
    expect(cut.truncated).toBe(true);
    expect(cut.patch.length).toBeLessThanOrEqual(300);
    const bin = await filePatch(git, repo.dir, s1.tree, s2.tree, "img.bin");
    expect(bin.binary).toBe(true);
  });

  it("gives each file its own patch when several are asked for at once", async () => {
    const paths = ["u.txt", "large.txt", "a.txt"];
    const all = await filePatches(git, repo.dir, base, s2.tree, paths);
    expect([...all.keys()].sort()).toEqual([...paths].sort());
    for (const p of paths) {
      const { patch } = await filePatch(git, repo.dir, base, s2.tree, p, { contextLines: 0 });
      expect(all.get(p), p).toBe(patch);
    }
  });
});
