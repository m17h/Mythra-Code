// M1.9 (PC): the engine killed in the middle of Keep, Land and a check, and while it makes a new
// thread's worktree. One real engine process works on ten threads, each in its own repository, and
// is stopped at a different step in each (testing/holds.ts); then it is killed, once, and a new
// engine starts on the same home. Each test looks at one thread afterwards, all of them side by
// side: the UI shows what Git says, no folder is left half moved, the lease is free, nothing was
// committed, pushed or opened twice, and the user can go on.
// Needs a current mythra-spawn build; skips cleanly without one.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EntityOf } from "@mythra/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGh, fakeGh } from "./dev/fake-gh.ts";
import { findSpawnHelper, type ProcInfo } from "./testing/engine-process.ts";
import { armHold, clearHolds, heldAt } from "./testing/holds.ts";
import { git, KillFixture, type Scripts, type StartedThread } from "./testing/kill-fixture.ts";

/** One turn that waits for an approval, so the test makes the agent's edit meanwhile. */
const SCRIPTS: Scripts = {
  claude: {
    turns: [
      {
        steps: [
          { op: "approval", id: "a1", title: "Edit files?" },
          { op: "text", text: "done" },
        ],
      },
    ],
  },
};

type Land = NonNullable<EntityOf<"thread">["land"]>;

/** An attempt in its own repository, project and worktree. */
interface Attempt {
  name: string;
  repo: string;
  projectId: string;
  threadId: string;
  /** Its worktree and branch, and the commit Keep made. */
  dir: string;
  branch: string;
  kept: string;
  /** Where the user's `main` was before Land. */
  main: string;
}

const helper = findSpawnHelper();
let f: KillFixture;
let gh: FakeGh;
/** What ran below the engine when it was killed. */
let tree: ProcInfo[];
let keep: Attempt;
let attempt: Attempt;
let folder: Attempt;
let landed: Attempt;
let cleanup: Attempt;
let push: Attempt;
let pr: Attempt;
let check: Attempt;
let landCheck: Attempt;
let keeping: Promise<void>;
let checkRunId = "";
/** A thread whose worktree was being made, and its repository. */
let making: StartedThread;
let makingRepo: string;

const status = (dir: string) => git(dir, "status", "--porcelain", "--untracked-files=all");
const head = (dir: string) => git(dir, "rev-parse", "HEAD");
const landOf = (a: Attempt) => f.threadRow(a.threadId)?.land as Land;
const leaseOf = (a: Attempt) => f.checkoutOf(a.threadId)?.lease.state;
const gate = (a: Attempt) => join(f.root, `${a.name}.gate`);
const creates = (a: Attempt) =>
  gh.calls().filter((c) => c.startsWith("pr create") && c.includes(` ${a.branch} `)).length;
const pushes = (a: Attempt) =>
  git(`${a.repo}.git`, "reflog", "show", "--format=%H", a.branch).split("\n").length;

/** An attempt whose agent changed `notes.txt`; its Receipt is there. */
async function edited(name: string, o: { remote?: boolean } = {}): Promise<Attempt> {
  const repo = f.repo(name);
  if (o.remote) {
    // A bare repository behind a GitHub URL, rewritten when Git connects (GIT-014).
    const url = "https://github.com/acme/web.git";
    git(f.root, "init", "-q", "--bare", "-b", "main", `${repo}.git`);
    git(`${repo}.git`, "config", "core.logAllRefUpdates", "always");
    git(repo, "remote", "add", "origin", url);
    git(repo, "config", `url.${repo.replaceAll("\\", "/")}.git.insteadOf`, url);
    git(repo, "push", "-q", "-u", "origin", "main");
  }
  const projectId = await f.project(repo);
  const text = `Change the notes: ${name}`;
  const { threadId } = await f.thread({
    projectId,
    provider: "claude",
    checkout: "newWorktree",
    text,
  });
  const request = await f.openRequest(threadId);
  const checkout = f.checkoutOf(threadId);
  const dir = checkout?.path ?? "";
  writeFileSync(join(dir, "notes.txt"), "from the attempt\n");
  await f.client.call("request.answer", {
    requestId: request.id,
    answer: { kind: "approval", optionId: "allow" },
  });
  await f.until("the Receipt", () => f.threadRow(threadId)?.latestReceiptId);
  const branch = checkout?.branch ?? "";
  return { name, repo, projectId, threadId, dir, branch, kept: "", main: head(repo) };
}

async function keepIt(a: Attempt): Promise<void> {
  const r = await f.client.call("attempt.keep", {
    threadId: a.threadId,
    receiptId: f.threadRow(a.threadId)?.latestReceiptId ?? "",
    message: "Change the notes",
  });
  a.kept = (r.result as { commit: string }).commit;
}

async function startLand(a: Attempt, mode: "merge" | "pr"): Promise<void> {
  const p = await f.client.call("land.preview", { threadId: a.threadId });
  expect(p.blocked).toBeNull();
  const args = { threadId: a.threadId, mode, target: "main", previewId: p.previewId };
  await f.client.call("land.start", args);
}

/** The user presses Land again; the record it ends with. */
async function landAgain(a: Attempt, mode: "merge" | "pr"): Promise<Land> {
  const before = landOf(a)?.id;
  await startLand(a, mode);
  return f.until("the second Land to end", () => {
    const l = landOf(a);
    return l && l.id !== before && l.state !== "checking" && l.state !== "landing" ? l : null;
  });
}

/** An approved check that runs for as long as the attempt's gate file exists. */
async function gateCheck(a: Attempt): Promise<void> {
  const script = join(f.root, `${a.name}-check.js`);
  writeFileSync(gate(a), "");
  writeFileSync(
    script,
    [
      `const fs = require("node:fs");`,
      `fs.writeFileSync(${JSON.stringify(`${gate(a)}.running`)}, "");`,
      `const wait = () => fs.existsSync(${JSON.stringify(gate(a))}) && setTimeout(wait, 20);`,
      "wait();",
    ].join("\n"),
  );
  const command = `node "${script.replaceAll("\\", "/")}"`;
  await f.client.call("checks.save", {
    projectId: a.projectId,
    draft: { name: "gate", command, kind: "candidate" },
  });
}

describe.skipIf("skip" in helper)("the engine killed during Keep, Land and a check", () => {
  beforeAll(async () => {
    f = new KillFixture((helper as { bin: string }).bin);
    gh = fakeGh(join(f.root, "gh"));
    f.env.MYTHRA_FAKE_GH = gh.script;
    await f.start(SCRIPTS);
    [keep, attempt, folder, landed, cleanup, push, pr, check, landCheck] = await Promise.all([
      edited("keep"),
      edited("attempt"),
      edited("folder"),
      edited("landed"),
      edited("cleanup"),
      edited("push", { remote: true }),
      edited("pr", { remote: true }),
      edited("check"),
      edited("land-check"),
    ]);
    // Main moves on, so this attempt's Land has to merge it into the attempt first.
    writeFileSync(join(attempt.repo, "main.txt"), "main moved on\n");
    git(attempt.repo, "add", "main.txt");
    git(attempt.repo, "commit", "-q", "-m", "main moves on");
    attempt.main = head(attempt.repo);

    const hold = (a: Attempt, step: string, cwd: string) =>
      armHold(f.home, { id: a.name, step, cwd, when: "after" });
    // The branch has Keep's commit; nothing else knows.
    hold(keep, "git update-ref -m mythra: keep", keep.dir);
    keeping = keepIt(keep);
    await Promise.all([attempt, folder, landed, cleanup, push, pr, check, landCheck].map(keepIt));
    // The files have moved, in the attempt's folder and in the project folder; the branch hasn't.
    hold(attempt, "git read-tree -m -u", attempt.dir);
    hold(folder, "git read-tree -m -u", folder.repo);
    // Main has moved, the push has landed, the pull request is open; the engine hasn't heard.
    hold(landed, "git update-ref -m mythra: land", landed.repo);
    // Main has moved and the worktree is gone; its branch isn't.
    hold(cleanup, "git worktree remove", cleanup.repo);
    hold(push, "git push", push.repo);
    hold(pr, "gh pr create", pr.repo);
    await Promise.all([gateCheck(check), gateCheck(landCheck)]);
    await Promise.all([
      ...[attempt, folder, landed, cleanup, landCheck].map((a) => startLand(a, "merge")),
      ...[push, pr].map((a) => startLand(a, "pr")),
    ]);
    const runs = await f.client.call("checks.run", { threadId: check.threadId });
    checkRunId = (runs.result as { checkRunIds: string[] }).checkRunIds[0] ?? "";
    // A new thread: Git has made its worktree, and its message waits for it.
    makingRepo = f.repo("making");
    const projectId = await f.project(makingRepo);
    armHold(f.home, { id: "making", step: "git worktree add", cwd: makingRepo, when: "after" });
    making = await f.thread({ projectId, provider: "claude", checkout: "newWorktree", text: "go" });
    await f.until("every attempt to be at its step", () => {
      const running = [check, landCheck].every((a) => existsSync(`${gate(a)}.running`));
      return heldAt(f.home).length === 8 && running;
    });

    tree = await f.crash();
    clearHolds(f.home);
    await f.start(SCRIPTS);
  }, 120_000);

  afterAll(async () => {
    await f?.close();
  });

  it("sends nothing to a provider when it starts again", () => {
    expect(f.calls(f.engine.pid)).toEqual([]);
  });

  it.concurrent("Keep, with its commit made: records that commit, never a second one, and Land can go on", async () => {
    // The window resends the command that got no answer, with the same id.
    await keeping;

    expect(git(keep.repo, "rev-list", "--count", `main..${keep.branch}`)).toBe("1");
    expect(f.threadRow(keep.threadId)).toMatchObject({ review: "kept", keptCommit: keep.kept });
    expect(leaseOf(keep)).toBe("free");
    expect(status(keep.dir)).toBe("");
    expect(await landAgain(keep, "merge")).toMatchObject({ state: "landed", commit: keep.kept });
  });

  it.concurrent("Land, with the attempt's files moved and not its branch: puts them back, and lands when asked again", async () => {
    expect(landOf(attempt)).toMatchObject({ state: "interrupted", step: null });
    expect(leaseOf(attempt)).toBe("free");
    expect(head(attempt.dir)).toBe(attempt.kept);
    expect(status(attempt.dir)).toBe("");
    expect(head(attempt.repo)).toBe(attempt.main);

    expect(await landAgain(attempt, "merge")).toMatchObject({ state: "landed" });
    expect(readFileSync(join(attempt.repo, "notes.txt"), "utf8")).toBe("from the attempt\n");
    expect(existsSync(join(attempt.repo, "main.txt"))).toBe(true);
    expect(status(attempt.repo)).toBe("");
  });

  it.concurrent("Land, with the project folder's files moved and not main: puts them back, and lands when asked again", async () => {
    expect(landOf(folder)).toMatchObject({ state: "interrupted", step: null });
    expect(leaseOf(folder)).toBe("free");
    expect(head(folder.repo)).toBe(folder.main);
    expect(status(folder.repo)).toBe("");
    expect(readFileSync(join(folder.repo, "notes.txt"), "utf8")).toBe("hello\n");

    expect(await landAgain(folder, "merge")).toMatchObject({ state: "landed" });
    expect(head(folder.repo)).toBe(folder.kept);
    expect(status(folder.repo)).toBe("");
  });

  it.concurrent("Land, with main moved: says it landed, and leaves the worktree for the user", async () => {
    expect(landOf(landed)).toMatchObject({ state: "landed", step: null, commit: landed.kept });
    expect(leaseOf(landed)).toBe("free");
    expect(head(landed.repo)).toBe(landed.kept);
    expect(status(landed.repo)).toBe("");
    expect(f.notices(landed.threadId, "land").at(-1)).toMatch(/^Landed in main as /);
    expect(landOf(landed).inventory?.kept.map((e) => e.kind)).toContain("worktree");
    expect(existsSync(landed.dir)).toBe(true);
  });

  it.concurrent("Land, with the worktree removed: says it landed, and that the worktree is gone", async () => {
    expect(landOf(cleanup)).toMatchObject({ state: "landed", step: null, commit: cleanup.kept });
    expect(head(cleanup.repo)).toBe(cleanup.kept);
    expect(existsSync(cleanup.dir)).toBe(false);
    expect(f.checkoutOf(cleanup.threadId)?.removedAt).toBeTruthy();
    expect(landOf(cleanup).inventory?.removed.map((e) => e.kind)).toContain("worktree");
  });

  it.concurrent("a new thread, with its worktree half made: makes it again, and sends the message once, when released", async () => {
    await f.until("the worktree", () => f.checkoutOf(making.threadId)?.setup !== "pending");
    expect(f.checkoutOf(making.threadId)).toMatchObject({ setup: "done" });
    expect(f.turnRow(making.turnId)).toMatchObject({ status: "queued", delivery: "notSent" });
    expect(f.threadRow(making.threadId)?.hold).toMatchObject({ reason: "engineRestart" });
    expect(f.calls(f.engine.pid).filter((c) => c === "send claude go")).toEqual([]);

    await f.client.call("thread.releaseHold", { threadId: making.threadId });
    await f.openRequest(making.threadId);
    expect(f.calls(f.engine.pid).filter((c) => c === "send claude go")).toHaveLength(1);
    // One worktree besides the project folder: the half-made one isn't left behind.
    expect(git(makingRepo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(
      2,
    );
  });

  it.concurrent("Land, with the push landed: never pushes again, and opens the pull request when asked", async () => {
    expect(landOf(push)).toMatchObject({ state: "interrupted", push: { state: "unknown" } });
    expect(leaseOf(push)).toBe("free");
    await f.client.call("land.refresh", { threadId: push.threadId });
    await f.until("the push to be found", () => landOf(push).push?.state === "pushed");

    expect(await landAgain(push, "pr")).toMatchObject({ state: "prOpen", pr: { state: "open" } });
    expect(pushes(push)).toBe(1);
    expect(creates(push)).toBe(1);
  });

  it.concurrent("Land, with the pull request opened: finds it, and never opens a second one", async () => {
    expect(landOf(pr)).toMatchObject({ state: "interrupted", pr: { state: "unknown" } });
    expect(leaseOf(pr)).toBe("free");
    await f.client.call("land.refresh", { threadId: pr.threadId });
    await f.until("the pull request to be found", () => landOf(pr).state === "prOpen");

    expect(landOf(pr).pr).toMatchObject({ state: "open", base: "main" });
    expect(pushes(pr)).toBe(1);
    expect(creates(pr)).toBe(1);
  });

  it.concurrent("a check: cancelled, not failed, its process gone, and it can run again", async () => {
    expect(tree.some((p) => p.commandLine.includes("check-check.js"))).toBe(true);
    const run = () => f.state.entities.checkRun.get(checkRunId);
    expect(run()).toMatchObject({ status: "cancelled", cancelReason: "engineStopped" });
    expect(leaseOf(check)).toBe("free");

    rmSync(gate(check));
    const again = await f.client.call("checks.run", { threadId: check.threadId });
    checkRunId = (again.result as { checkRunIds: string[] }).checkRunIds[0] ?? "";
    await f.until("the check to pass", () => run()?.status === "passed");
  });

  it.concurrent("Land's own check: Land is interrupted with main as it was, and lands when asked again", async () => {
    expect(tree.some((p) => p.commandLine.includes("land-check-check.js"))).toBe(true);
    expect(landOf(landCheck)).toMatchObject({ state: "interrupted", step: null });
    expect(leaseOf(landCheck)).toBe("free");
    expect(head(landCheck.repo)).toBe(landCheck.main);
    expect(status(landCheck.repo)).toBe("");

    rmSync(gate(landCheck));
    expect(await landAgain(landCheck, "merge")).toMatchObject({
      state: "landed",
      checks: { total: 1, failed: [] },
    });
    expect(head(landCheck.repo)).toBe(landCheck.kept);
  });
});
