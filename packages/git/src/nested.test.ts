import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { changedNested, readNested } from "./nested.ts";
import { createGit } from "./run.ts";
import { captureSnapshot } from "./snapshots.ts";
import { makeRepo, removeTempDirs } from "./test-repo.ts";
import { initRepo } from "./testing/repo-template.ts";

const git = createGit();
afterAll(removeTempDirs);

// quirk: PLATFORM-065
it("tells which repositories inside a checkout changed, which its own trees can't", async () => {
  const repo = makeRepo();
  repo.write("a.txt", "one\n");
  repo.commitAll("init");
  const nest = (name: string, commit = true) => {
    const dir = path.join(repo.dir, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "f.txt"), "one\n");
    initRepo(dir, { commit });
    return path.join(dir, "f.txt");
  };
  const edited = nest("libs/edited");
  const dirty = nest("dirty");
  const unborn = nest("unborn", false);
  nest("same");
  writeFileSync(dirty, "changed before the turn\n");
  // A submodule that isn't checked out: a link in the index, and an empty folder without a `.git`.
  repo.git(["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},absent`]);
  mkdirSync(path.join(repo.dir, "absent"));

  const look = async () => {
    const snap = await captureSnapshot(git, repo.dir, { nested: true });
    return { tree: snap.tree, nested: await readNested(git, repo.dir, snap.nested ?? []) };
  };
  const before = await look();
  expect([...before.nested.keys()].sort()).toEqual(["dirty", "libs/edited", "same", "unborn"]);

  writeFileSync(edited, "two\n");
  writeFileSync(dirty, "changed again\n");
  rmSync(unborn);
  const after = await look();
  expect(after.tree).toBe(before.tree);
  expect(changedNested(before.nested, after.nested)).toEqual(["dirty", "libs/edited", "unborn"]);

  nest("made");
  expect(changedNested(after.nested, (await look()).nested)).toEqual(["made"]);
});
