import { spawn } from "node:child_process";
import { existsSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { type GitProcess, gitProcesses, worksIn } from "./git-processes.ts";
import { createGit, gitProgram } from "./run.ts";
import { removeStaleLock } from "./stale-lock.ts";
import { makeRepo, removeTempDirs } from "./test-repo.ts";

const git = createGit();
afterAll(removeTempDirs);

/** A repository with a lock written `ageMs` ago. */
function locked(ageMs: number) {
  const repo = makeRepo();
  repo.write("a.txt", "one\n");
  repo.commitAll("init");
  const lock = repo.write(".git/index.lock", "");
  const at = new Date(Date.now() - ageMs);
  utimesSync(lock, at, at);
  return { repo, lock, at: at.getTime() };
}

// quirk: PLATFORM-063
it("removes only an old index lock of the repository that no Git command can still hold", async () => {
  const { repo, lock, at } = locked(60_000);
  const other = locked(60_000);
  const p = (o: Partial<GitProcess>): GitProcess => {
    return { pid: 7, startedAt: at - 1_000, command: "git status", cwd: null, ...o };
  };
  const remove = (file: string, ...running: GitProcess[]) =>
    removeStaleLock(git, repo.dir, file, { processes: async () => running });

  expect(await remove(repo.write("index.lock", ""))).toEqual({ as: "notALock" });
  expect(await remove(other.lock)).toEqual({ as: "notALock" });

  const here = [{ command: `git -C "${repo.dir}" commit` }, { cwd: path.join(repo.dir, "src") }];
  for (const o of here) {
    // Even one that's too young to have made the lock: it works in there now.
    const seen = await remove(lock, p({ ...o, startedAt: Date.now() }));
    expect(seen).toEqual({ as: "inUse", pid: 7, sure: true });
  }
  // Nobody knows where these run.
  expect(await remove(lock, p({}))).toEqual({ as: "inUse", pid: 7, sure: false });
  expect(await remove(lock, p({ startedAt: null }))).toMatchObject({ as: "inUse" });
  const failing = async () => Promise.reject(new Error("no list"));
  expect(await removeStaleLock(git, repo.dir, lock, { processes: failing })).toEqual({
    as: "unknown",
  });
  const fresh = { now: at + 1_000, processes: async () => [] };
  expect(await removeStaleLock(git, repo.dir, lock, fresh)).toEqual({ as: "fresh" });
  expect(existsSync(lock)).toBe(true);

  const elsewhere = p({ command: `git -C "${other.repo.dir}" commit` });
  const young = p({ startedAt: Date.now() });
  const watcher = p({ command: "git fsmonitor--daemon run --detach" });
  expect(await remove(lock, elsewhere, young, watcher)).toEqual({ as: "removed" });
  expect(existsSync(lock)).toBe(false);
  expect(await remove(lock)).toEqual({ as: "gone" });
  expect(existsSync(other.lock)).toBe(true);
});

// quirk: PLATFORM-064
it("finds a running Git command, with when it started and where it works", async () => {
  const { repo } = locked(0);
  const args = ["-C", repo.dir, "cat-file", "--batch"];
  const child = spawn(gitProgram(process.env), args, { stdio: ["pipe", "ignore", "ignore"] });
  try {
    const found = (await gitProcesses()).find((p) => p.pid === child.pid);
    expect(Math.abs((found?.startedAt ?? 0) - Date.now())).toBeLessThan(120_000);
    expect(found && (await worksIn(found, [repo.dir]))).toBe("here");
  } finally {
    child.stdin.end();
    await new Promise((done) => child.once("exit", done));
  }
});
