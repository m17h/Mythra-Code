import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { createGit } from "./run.ts";
import { captureSnapshot } from "./snapshots.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";

afterAll(removeTempDirs);

it("removes what an engine that died left there over a day ago, and nothing newer", async () => {
  const temp = tempDir();
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, temp);
  const left = (name: string, hoursAgo: number) => {
    const dir = path.join(temp, "mythra-scratch", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "work.index"), "");
    const at = new Date(Date.now() - hoursAgo * 3_600_000);
    utimesSync(dir, at, at);
    return dir;
  };
  const [old, recent] = [left("old", 25), left("recent", 23)];
  const repo = makeRepo();
  repo.write("a.txt", "a\n");
  repo.commitAll("init");
  await captureSnapshot(createGit(), repo.dir);
  while (existsSync(old)) await new Promise((r) => setTimeout(r, 10));
  // The snapshot's own is gone too.
  expect(readdirSync(path.dirname(recent))).toEqual(["recent"]);
});
