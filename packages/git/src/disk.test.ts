// Sizes for the disk budget (M4.6): what removing a folder really frees, and what one engine's
// snapshots take in a repository it shares with the user and with other engines.
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { folderBytes, freeBytes, snapshotBytes } from "./disk.ts";
import { createGit } from "./run.ts";
import { captureSnapshot } from "./snapshots.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";

afterAll(removeTempDirs);

describe("folderBytes", () => {
  it("counts what removing the folder frees: not pnpm's hard links, nor what a link leads to", async () => {
    const root = tempDir();
    const store = path.join(root, "store");
    const wt = path.join(root, "wt");
    mkdirSync(store);
    mkdirSync(path.join(wt, "node_modules", "dep"), { recursive: true });
    writeFileSync(path.join(store, "pkg.js"), Buffer.alloc(50_000));
    linkSync(path.join(store, "pkg.js"), path.join(wt, "node_modules", "dep", "pkg.js"));
    symlinkSync(store, path.join(wt, "linked"), "junction");
    writeFileSync(path.join(wt, "build.log"), Buffer.alloc(3_000));

    expect(await folderBytes(wt)).toEqual({ bytes: 3_000, complete: true });
    expect(await folderBytes(path.join(root, "gone"))).toEqual({ bytes: 0, complete: true });
  });

  it("says so when it was stopped before the end", async () => {
    const wt = tempDir();
    writeFileSync(path.join(wt, "a"), "a");
    expect((await folderBytes(wt, { signal: AbortSignal.abort() })).complete).toBe(false);
  });
});

it("reads the free space of a drive before the folder is there", async () => {
  expect(await freeBytes(path.join(tempDir(), "not", "yet"))).toBeGreaterThan(0);
});

it("counts only what one owner's snapshots keep that no branch holds", async () => {
  const repo = makeRepo();
  const git = createGit();
  repo.write("a.txt", "a\n");
  repo.commitAll("start");
  const mine = { scopePrefix: "hst_ME." };
  expect(await snapshotBytes(git, repo.dir, mine)).toBe(0);

  repo.write("draft.bin", randomBytes(200_000));
  await captureSnapshot(git, repo.dir, { scope: "hst_ME.turn" });
  expect(await snapshotBytes(git, repo.dir, mine)).toBeGreaterThan(190_000);
  expect(await snapshotBytes(git, repo.dir, { scopePrefix: "hst_OTHER." })).toBe(0);

  // Committed, the file is the user's: dropping the snapshot wouldn't free it.
  repo.commitAll("keep it");
  expect(await snapshotBytes(git, repo.dir, mine)).toBeLessThan(5_000);
  expect(await snapshotBytes(git, tempDir(), mine)).toBeNull();
});
