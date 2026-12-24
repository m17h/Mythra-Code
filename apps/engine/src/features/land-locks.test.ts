// A Git lock in Land's way, through `dispatch`: a leftover one is removed only when no Git command runs
// there, and a Keep it blocked is finished when asked.
import { spawn } from "node:child_process";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "@mythra/git/testing";
import { afterEach, expect, it } from "vitest";
import { closeEngine, h, keptAttempt, land, settled, slash, snap, start } from "./land-fixture.ts";

afterEach(closeEngine);

it("stops on a lock a dead Git left, which goes when asked, but never while a Git runs there; then it lands", async () => {
  const projectId = await start();
  const { threadId } = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });
  const lock = join(h.projectDir, ".git", "index.lock");
  writeFileSync(lock, "");
  // Older than any Git command this computer happens to run meanwhile.
  utimesSync(lock, new Date(0), new Date(0));
  await land(threadId, "merge");
  const stopped = await settled(threadId, "failed", "landed");
  expect(stopped).toMatchObject({ state: "failed", lock: slash(lock) });
  const offers = async () =>
    (await snap(threadId)).items.filter((i) => i.type === "notice" && i.lock !== undefined);
  expect(await offers()).toHaveLength(1);

  const remove = () => h.dispatch("git.removeLock", { threadId, lock: stopped.lock });
  const running = spawn("git", ["-C", h.projectDir, "cat-file", "--batch"], { stdio: "pipe" });
  const refused = await remove();
  running.stdin.end();
  await new Promise((done) => running.once("close", done));
  expect(refused).toMatchObject({ ok: false, error: { data: { code: "INVALID_STATE" } } });
  expect(existsSync(lock)).toBe(true);

  expect(await remove()).toMatchObject({ ok: true });
  expect(existsSync(lock)).toBe(false);
  expect((await snap(threadId)).thread.land?.lock).toBeUndefined();
  expect(await offers()).toEqual([]);
  await land(threadId, "merge");
  expect((await settled(threadId, "failed", "landed")).state).toBe("landed");
});

it("finishes a Keep whose index a lock blocked, once asked, so a commit no longer undoes the kept work", async () => {
  const projectId = await start();
  let lock = "";
  const { threadId, dir, kept } = await keptAttempt(
    projectId,
    { "notes.txt": "from the attempt\n", "README.md": "kept\n" },
    (dir) => {
      // The agent had staged a version it then changed: neither what was there before nor what's kept.
      writeFileSync(join(dir, "README.md"), "half done\n");
      git(dir, "add", "README.md");
      writeFileSync(join(dir, "README.md"), "kept\n");
      lock = git(dir, "rev-parse", "--path-format=absolute", "--git-path", "index.lock");
      writeFileSync(lock, "");
      utimesSync(lock, new Date(0), new Date(0));
    },
  );
  const notices = async () =>
    (await snap(threadId)).items.filter((i) => i.type === "notice" && i.unfinishedKeep);
  const [item] = await notices();
  expect(item).toMatchObject({ lock, unfinishedKeep: { commit: kept } });
  // What a plain commit would undo.
  expect(git(dir, "diff", "--cached", "--name-status")).toBe("M\tREADME.md\nM\tnotes.txt");

  // Removing the lock only makes it possible.
  await h.ok("git.removeLock", { threadId, lock });
  const [waiting] = await notices();
  expect(waiting).toMatchObject({ id: item?.id, unfinishedKeep: { commit: kept } });
  expect(waiting).not.toHaveProperty("lock");

  const finish = () => h.dispatch("attempt.finishKeep", { threadId, itemId: item?.id });
  git(dir, "update-ref", "--no-deref", "HEAD", "HEAD~1");
  const elsewhere = git(dir, "ls-files", "-s");
  expect(await finish()).toMatchObject({
    ok: false,
    error: { data: { code: "INVALID_STATE", details: { state: "headMoved" } } },
  });
  expect(git(dir, "ls-files", "-s")).toBe(elsewhere);
  git(dir, "symbolic-ref", "HEAD", `refs/heads/${(await snap(threadId)).checkout?.branch}`);

  expect(await finish()).toMatchObject({ ok: true });
  expect(git(dir, "status", "--porcelain")).toBe("");
  expect(git(dir, "rev-parse", "HEAD")).toBe(kept);
  expect(await notices()).toEqual([]);
  expect(await finish()).toMatchObject({ ok: false });
});
