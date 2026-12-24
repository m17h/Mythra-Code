// Land with the user's own uncommitted changes in the way (protocol.md §6 "Land"), through `dispatch`: it
// asks before any check runs, and set aside or committed, no edit is lost.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "@mythra/git/testing";
import { afterEach, expect, it } from "vitest";
import {
  closeEngine,
  gateCheck,
  h,
  keptAttempt,
  land,
  landNotices,
  preview,
  settled,
  snap,
  start,
} from "./land-fixture.ts";
import { until } from "./test-harness.ts";

afterEach(closeEngine);

it("asks before any check runs what to do with your changes in the way; set aside, they come back, landed or not", async () => {
  const lines = (at: number, text: string) =>
    `${["1", "2", "3", "4", "5", "6", "7"].with(at, text).join("\n")}\n`;
  const projectId = await start({ files: { "list.txt": lines(0, "1"), "other.txt": "other\n" } });
  const a = await keptAttempt(projectId, { "list.txt": lines(0, "agent") });
  const { hold } = await gateCheck(projectId);
  const file = join(h.projectDir, "list.txt");
  writeFileSync(file, lines(6, "me"));
  writeFileSync(join(h.projectDir, "other.txt"), "mine\n");
  const status = () => git(h.projectDir, "status", "--porcelain");
  const before = status();

  expect((await preview(a.threadId)).mine).toEqual({
    files: [{ path: "list.txt", kind: "edited" }],
    commit: { available: true, reason: null },
    others: { count: 1, paths: ["other.txt"] },
  });
  await expect(land(a.threadId, "merge")).rejects.toThrow(/list\.txt/);
  expect((await snap(a.threadId)).thread.land).toBeUndefined();

  // Main moves while the checks run, so it doesn't land: nothing of the user's is any different.
  writeFileSync(hold, "");
  await land(a.threadId, "merge", { as: "setAside" });
  await until(async () => (await h.engine.activity()).runningChecks > 0);
  expect(readFileSync(file, "utf8")).toBe(lines(6, "me"));
  git(h.projectDir, "commit", "-q", "--allow-empty", "-m", "something else");
  rmSync(hold);
  expect((await settled(a.threadId, "failed", "landed")).state).toBe("failed");
  expect(readFileSync(file, "utf8")).toBe(lines(6, "me"));
  expect(status()).toBe(before);

  await land(a.threadId, "merge", { as: "setAside" });
  const landed = await settled(a.threadId, "failed", "landed");
  expect(landed.state).toBe("landed");
  expect(landed.setAside).toBeUndefined();
  expect(readFileSync(file, "utf8")).toBe(lines(6, "me").replace("1", "agent"));
  expect(status()).toBe(before);
  expect(git(h.projectDir, "stash", "list")).toBe("");
  expect((await landNotices(a.threadId)).at(-1)).toMatch(/Your changes to list\.txt are back\.$/);
});

it("commits your changes in the way, and only those, then lands on top of them", async () => {
  const projectId = await start({ files: { "a.txt": "a\n", "b.txt": "b\n" } });
  const a = await keptAttempt(projectId, { "a.txt": "agent\n", "new.txt": "same\n" });
  writeFileSync(join(h.projectDir, "new.txt"), "same\n");
  writeFileSync(join(h.projectDir, "b.txt"), "mine\n");
  expect((await preview(a.threadId)).mine?.files).toEqual([{ path: "new.txt", kind: "untracked" }]);
  await land(a.threadId, "merge", { as: "commit", message: "My new file" });
  const landed = await settled(a.threadId, "failed", "conflict", "landed");
  expect(landed).toMatchObject({
    state: "landed",
    mineCommit: { state: "done", files: ["new.txt"] },
  });
  const mine = landed.mineCommit?.commit ?? "";
  expect(git(h.projectDir, "show", "--format=%s", "--name-only", mine)).toBe(
    "My new file\n\nnew.txt",
  );
  expect(git(h.projectDir, "log", "--format=%H", "main").split("\n")).toContain(mine);
  expect(git(h.projectDir, "status", "--porcelain")).toBe("M b.txt");
});

it("keeps your file in the stash when it no longer fits, and puts it back with both versions when asked", async () => {
  const projectId = await start();
  const { threadId } = await keptAttempt(projectId, { "new.txt": "from the attempt\n" });
  const file = join(h.projectDir, "new.txt");
  writeFileSync(file, "mine\n");
  await land(threadId, "merge", { as: "setAside" });
  const landed = await settled(threadId, "failed", "landed");
  const [kept] = landed.setAside ?? [];
  expect(landed.state).toBe("landed");
  expect(kept).toMatchObject({ files: ["new.txt"], state: "kept" });
  expect(readFileSync(file, "utf8")).toBe("from the attempt\n");
  const stash = kept?.stash ?? "";
  expect(git(h.projectDir, "show", `${stash}^3:new.txt`)).toBe("mine");
  expect(git(h.projectDir, "stash", "list", "--format=%H %gs")).toBe(`${stash} ${kept?.name}`);

  writeFileSync(file, "newer\n");
  const again = () => h.dispatch("land.putBack", { threadId, stash });
  expect(await again()).toMatchObject({ ok: false, error: { data: { code: "INVALID_STATE" } } });
  expect(readFileSync(file, "utf8")).toBe("newer\n");
  git(h.projectDir, "checkout", "--", "new.txt");
  expect(await again()).toMatchObject({ ok: true });
  expect(readFileSync(file, "utf8")).toMatch(/from the attempt\n=+\nmine\n/);
  expect((await snap(threadId)).thread.land?.setAside).toMatchObject([{ state: "marked" }]);
  expect(git(h.projectDir, "stash", "list", "--format=%H")).toBe(stash);
});
