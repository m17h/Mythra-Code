// Try another approach end to end through dispatch, on the real engine, store and Git with the
// scripted fake provider. The engine app's repro.test.ts covers a source that has its own worktree.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SnapshotOf } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { createGitPort } from "../engine/git-port.ts";
import { Harness, until } from "../engine/testing/harness.ts";
import { pendingBase } from "../engine/worktree.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

it("starts from the task's first message and files, while the first attempt still works", async () => {
  const more = turn().text("Working on it.").sleep(30_000).end();
  h = await Harness.start(
    { turns: [turn().text("First try.").end(), more] },
    { git: true, claude: { turns: [turn().text("Another way.").end()] } },
  );
  const { engine, projectDir } = h;
  const readme = join(projectDir, "README.md");
  writeFileSync(readme, "not committed yet\n");
  const { threadId: a, turnId } = await h.newThread(await h.project(), "Fix the login redirect");
  await until(async () => (await h?.turn(a, turnId as string))?.status === "completed");

  // A changed the file and committed, and is at work on something else by now.
  writeFileSync(readme, "attempt A's version\n");
  execFileSync("git", ["commit", "-qam", "A's change"], { cwd: projectDir, stdio: "pipe" });
  await h.ok("turn.send", { threadId: a, input: { text: "Now the logout path" } });
  await until(async () => (await h?.thread(a))?.thread.activity === "running");

  const { taskId } = (await h.thread(a)).thread;
  const task = () =>
    engine.snapshot("task", { taskId }).then((r) => r.snapshot as SnapshotOf<"task">);
  const args = {
    sourceThreadId: a,
    binding: { provider: "claude", model: "fake-opus", permissionMode: "ask" },
  };
  const expectRev = (await task()).task.rev;
  const clicks = [1, 2].map(() => h?.dispatch("attempt.tryAnother", args, { expectRev }));
  const replies = (await Promise.all(clicks)).map((r) => (r?.ok ? "ok" : r?.error.data.code));
  expect(replies.sort()).toEqual(["REVISION_CONFLICT", "ok"]); // a double click makes one attempt

  const { threads } = await task();
  expect(threads.map((t) => [t.label, t.lineage.kind])).toEqual([
    ["A", "root"],
    ["B", "sibling"],
  ]);
  const b = threads[1] as (typeof threads)[number];
  const made = await until(async () => {
    const s = await h?.thread(b.id);
    return s?.checkout?.path && s.turns[0]?.status === "completed" ? s : null;
  });
  expect(made.turns[0]?.input.text).toBe("Fix the login redirect");
  const file = readFileSync(join(made.checkout?.path ?? "", "README.md"), "utf8");
  expect(file.trim()).toBe("not committed yet");
  expect((await h.thread(a)).thread.activity).toBe("running");
  // A restart before the worktree was made creates it from the same files, not from the tip.
  const core = { store: engine.store, ports: { git: createGitPort() } };
  expect(await pendingBase(core, b)).toMatchObject({
    base: { tree: expect.stringMatching(/^[0-9a-f]{40}$/) },
  });
});
