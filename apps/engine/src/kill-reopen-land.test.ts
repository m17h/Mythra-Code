// M1.9: the engine killed in the middle of Keep, Land, a plan item's tick, a check and a second
// opinion, and while it makes a new thread's worktree. One real engine process works on fourteen threads,
// each in its own repository, and is stopped at a different step in each (testing/holds.ts); then it is
// killed, once, and a new engine starts on the same home. Each test looks at one thread afterwards, all
// of them side by side: the UI shows what Git says, no folder is left half moved, the lease is free,
// nothing was committed, pushed, opened or asked twice, and the user can go on.
// Needs a current mythra-spawn build; skips cleanly without one.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EntityOf } from "@mythra/client";
import { git, tipOf } from "@mythra/git/testing";
import type { LandMine } from "@mythra/protocol";
import type { FakeScript, FakeTurn } from "@mythra/provider-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGh, fakeGh } from "./dev/fake-gh.ts";
import { findSpawnHelper, type ProcInfo } from "./testing/engine-process.ts";
import { armHold, clearHolds, heldAt } from "./testing/holds.ts";
import { KillFixture, type Scripts, type StartedThread } from "./testing/kill-fixture.ts";

/** The provider that gives second opinions. */
const reviewer = (steps: FakeTurn["steps"]): FakeScript => ({
  permissionModes: [{ id: "look", label: "Read only", level: "readOnly" }],
  turns: [{ steps }],
});

const SCRIPTS: Scripts = {
  /** One turn that waits for an approval, so the test makes the agent's edit meanwhile. */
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
  codex: reviewer([
    { op: "text", text: "Half a thought" },
    { op: "sleep", ms: 600_000 },
  ]),
};

/** For the engine after the kill: a reviewer that answers. */
const REOPENED: Scripts = {
  ...SCRIPTS,
  codex: reviewer([{ op: "text", text: '{"summary": "Looks right.", "findings": []}' }]),
};

/** For a thread that does a plan's item: committed on main as PLAN.md. */
const PLAN = "# Plan\n\n- [ ] M1 Change the notes\n";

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
let tick: Attempt;
let reviewed: Attempt;
let aside: Attempt;
let committed: Attempt;
let keeping: Promise<void>;
/** The tick's commit. */
let ticking: Promise<string>;
let checkRunId = "";
/** A plan's item whose worktree was being made, its repository, and the commit it was sent from. */
let making: SentItem;
let makingRepo: string;
let makingBase: string;

const status = (dir: string) => git(dir, "status", "--porcelain", "--untracked-files=all");
const head = (dir: string) => tipOf(dir);
const landOf = (a: Attempt) => f.threadRow(a.threadId)?.land as Land;
const leaseOf = (a: Attempt) => f.checkoutOf(a.threadId)?.lease.state;
const gate = (a: Attempt) => join(f.root, `${a.name}.gate`);
const creates = (a: Attempt) =>
  gh.calls().filter((c) => c.startsWith("pr create") && c.includes(` ${a.branch} `)).length;
const pushes = (a: Attempt) =>
  git(`${a.repo}.git`, "reflog", "show", "--format=%H", a.branch).split("\n").length;
const worktrees = (repo: string) =>
  git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length;
/** What an engine sent to a provider. */
const sends = (provider: string, pid = f.engine.pid) =>
  f.calls(pid).filter((c) => c.startsWith(`send ${provider} `));
/** The copies that second opinions read. */
const copies = () => readdirSync(`${f.home}-reviews`);
const opinions = () => [...f.state.entities.reviewRun.values()];

interface SentItem extends StartedThread {
  taskId: string;
}

/** Sends the item of the plan in `repo` to an agent. */
async function sendItem(repo: string, projectId: string): Promise<SentItem> {
  writeFileSync(join(repo, "PLAN.md"), PLAN);
  git(repo, "add", "PLAN.md");
  git(repo, "commit", "-q", "-m", "a plan");
  const { items } = await f.client.call("plan.read", { projectId, path: "PLAN.md" });
  const r = await f.client.call("plan.dispatch", {
    projectId,
    path: "PLAN.md",
    items: items.map(({ key, digest }) => ({ key, digest })),
    binding: { provider: "claude", model: "fake-model", permissionMode: "ask" },
  });
  const [sent] = (r.result as { started: SentItem[] }).started;
  if (!sent) throw new Error("the item wasn't sent");
  f.client.subscribe("thread", { threadId: sent.threadId });
  return sent;
}

/** An attempt whose agent changed `notes.txt`; its Receipt is there. */
async function edited(name: string, o: { remote?: boolean; plan?: boolean } = {}) {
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
  const { threadId } = o.plan
    ? await sendItem(repo, projectId)
    : await f.thread({ projectId, provider: "claude", checkout: "newWorktree", text });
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
  const a: Attempt = { name, repo, projectId, threadId, dir, branch, kept: "", main: head(repo) };
  return a;
}

async function keepIt(a: Attempt): Promise<void> {
  const r = await f.client.call("attempt.keep", {
    threadId: a.threadId,
    receiptId: f.threadRow(a.threadId)?.latestReceiptId ?? "",
    message: "Change the notes",
  });
  a.kept = (r.result as { commit: string }).commit;
}

/** `tickPlan`: tick the plan's item with it. */
async function startLand(
  a: Attempt,
  mode: "merge" | "pr",
  tickPlan = false,
  mine?: LandMine,
): Promise<void> {
  const p = await f.client.call("land.preview", { threadId: a.threadId });
  expect(p.blocked).toBeNull();
  const args = { threadId: a.threadId, mode, target: "main", previewId: p.previewId, tickPlan };
  const own = mine ? { mine } : {};
  await f.client.call("land.start", { ...args, ...own });
}

/** The user presses Land, or Land again; the record it ends with. */
async function land(a: Attempt, mode: "merge" | "pr"): Promise<Land> {
  const before = landOf(a)?.id;
  await startLand(a, mode);
  return f.until(`${a.name}'s Land to end`, () => {
    const l = landOf(a);
    return l && l.id !== before && l.state !== "checking" && l.state !== "landing" ? l : null;
  });
}

/** The user ticks the item an attempt has landed for; the tick's commit. */
async function tickItem(a: Attempt): Promise<string> {
  const taskId = f.threadRow(a.threadId)?.taskId ?? "";
  const { previewId } = await f.client.call("plan.tickPreview", { taskId });
  const r = await f.client.call("plan.tick", { taskId, previewId });
  return (r.result as { commit: string }).commit;
}

/** The user asks the other provider for a second opinion. */
async function askOpinion(a: Attempt): Promise<void> {
  const { taskId, latestReceiptId } = f.threadRow(a.threadId) as EntityOf<"thread">;
  f.client.subscribe("task", { taskId });
  await f.client.call("review.start", {
    threadId: a.threadId,
    receiptId: latestReceiptId ?? "",
    provider: "codex",
    model: "fake-model",
    billing: "subscription",
  });
}

/** A command that runs for as long as the attempt's gate file exists; what it's given comes out again. */
function gated(a: Attempt): string {
  const script = join(f.root, `${a.name}-gated.js`);
  writeFileSync(gate(a), "");
  writeFileSync(
    script,
    [
      `const fs = require("node:fs");`,
      `fs.writeFileSync(${JSON.stringify(`${gate(a)}.running`)}, "");`,
      `const wait = () => fs.existsSync(${JSON.stringify(gate(a))}) && setTimeout(wait, 20);`,
      "wait();",
      "process.stdin.pipe(process.stdout);",
    ].join("\n"),
  );
  return `"${process.execPath}" "${script.replaceAll("\\", "/")}"`;
}

/** An approved check that waits at the attempt's gate. */
async function gateCheck(a: Attempt): Promise<void> {
  await f.client.call("checks.save", {
    projectId: a.projectId,
    draft: { name: "gate", command: gated(a), kind: "candidate" },
  });
}

/** Git itself waits at the attempt's gate from now on, with `notes.txt` half written. */
function gateGit(a: Attempt): void {
  git(a.repo, "config", "filter.gate.smudge", gated(a));
  mkdirSync(join(a.repo, ".git", "info"), { recursive: true });
  writeFileSync(join(a.repo, ".git", "info", "attributes"), "notes.txt filter=gate\n");
}

describe.skipIf("skip" in helper)("the engine killed during Keep, Land, a check and more", () => {
  beforeAll(async () => {
    f = new KillFixture((helper as { bin: string }).bin);
    gh = fakeGh(join(f.root, "gh"));
    f.env.MYTHRA_FAKE_GH = gh.script;
    await f.start(SCRIPTS);
    [
      keep,
      attempt,
      folder,
      landed,
      cleanup,
      push,
      pr,
      check,
      landCheck,
      tick,
      reviewed,
      aside,
      committed,
    ] = await Promise.all([
      edited("keep"),
      edited("attempt"),
      edited("folder"),
      edited("landed", { plan: true }),
      edited("cleanup"),
      edited("push", { remote: true }),
      edited("pr", { remote: true }),
      edited("check"),
      edited("land-check"),
      edited("tick", { plan: true }),
      edited("reviewed"),
      edited("aside"),
      edited("committed"),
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
    const others = [
      attempt,
      folder,
      landed,
      cleanup,
      push,
      pr,
      check,
      landCheck,
      tick,
      aside,
      committed,
    ];
    await Promise.all(others.map(keepIt));
    // The files have moved in the attempt's folder, and its branch hasn't.
    hold(attempt, "git read-tree -m -u", attempt.dir);
    // Git is still moving the files in the project folder.
    gateGit(folder);
    // Main has moved, the push has landed, the pull request is open; the engine hasn't heard.
    hold(landed, "git update-ref -m mythra: land", landed.repo);
    // Main has moved and the worktree is gone; its branch isn't.
    hold(cleanup, "git worktree remove", cleanup.repo);
    hold(push, "git push", push.repo);
    hold(pr, "gh pr create", pr.repo);
    // The user's own changes are in the stash and gone from the folder; main hasn't moved.
    for (const a of [aside, committed]) writeFileSync(join(a.repo, "notes.txt"), "mine\n");
    hold(aside, "git read-tree -m -u", aside.repo);
    // Main has the commit of the user's changes; the index doesn't.
    hold(committed, "git update-ref -m commit:", committed.repo);
    await Promise.all([gateCheck(check), gateCheck(landCheck)]);
    await Promise.all([
      ...[attempt, folder, cleanup, landCheck].map((a) => startLand(a, "merge")),
      startLand(landed, "merge", true),
      startLand(aside, "merge", false, { as: "setAside" }),
      startLand(committed, "merge", false, { as: "commit", message: "Mine" }),
      ...[push, pr].map((a) => startLand(a, "pr")),
      // This one lands now; its item is ticked next.
      land(tick, "merge"),
    ]);
    await askOpinion(reviewed);
    const runs = await f.client.call("checks.run", { threadId: check.threadId });
    checkRunId = (runs.result as { checkRunIds: string[] }).checkRunIds[0] ?? "";
    // The plan in the project folder is ticked; main isn't yet.
    hold(tick, "git read-tree -m -u", tick.repo);
    ticking = tickItem(tick);
    // A new thread: Git has made its worktree, and its message waits for it.
    makingRepo = f.repo("making");
    armHold(f.home, { id: "making", step: "git worktree add", cwd: makingRepo, when: "after" });
    making = await sendItem(makingRepo, await f.project(makingRepo));
    makingBase = head(makingRepo);
    await f.until("every attempt to be at its step", () => {
      const running = [folder, check, landCheck].every((a) => existsSync(`${gate(a)}.running`));
      return heldAt(f.home).length === 10 && running && sends("codex").length === 1;
    });
    expect(copies()).not.toEqual([]);

    // Git outlives the engine; it goes on with the files only then.
    tree = await f.crash(() => rmSync(gate(folder)));
    clearHolds(f.home);
    // The user goes on in the project before Mythra is open again.
    git(makingRepo, "commit", "-q", "--allow-empty", "-m", "something else");
    await f.start(REOPENED);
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
    expect(await land(keep, "merge")).toMatchObject({ state: "landed", commit: keep.kept });
  });

  it.concurrent("Land, with the attempt's files moved and not its branch: puts them back, and lands when asked again", async () => {
    expect(landOf(attempt)).toMatchObject({ state: "interrupted", step: null });
    expect(leaseOf(attempt)).toBe("free");
    expect(head(attempt.dir)).toBe(attempt.kept);
    expect(status(attempt.dir)).toBe("");
    expect(head(attempt.repo)).toBe(attempt.main);

    expect(await land(attempt, "merge")).toMatchObject({ state: "landed" });
    expect(readFileSync(join(attempt.repo, "notes.txt"), "utf8")).toBe("from the attempt\n");
    expect(existsSync(join(attempt.repo, "main.txt"))).toBe(true);
    expect(status(attempt.repo)).toBe("");
  });

  it.concurrent("Land, with Git still moving the project folder's files: it finishes, then they go back, and it lands when asked again", async () => {
    expect(landOf(folder)).toMatchObject({ state: "interrupted", step: null });
    expect(leaseOf(folder)).toBe("free");
    expect(head(folder.repo)).toBe(folder.main);
    expect(status(folder.repo)).toBe("");
    expect(readFileSync(join(folder.repo, "notes.txt"), "utf8")).toBe("hello\n");

    expect(await land(folder, "merge")).toMatchObject({ state: "landed" });
    expect(head(folder.repo)).toBe(folder.kept);
    expect(status(folder.repo)).toBe("");
  });

  it.concurrent("Land, with the user's changes set aside: puts them back as they were, and nothing is left in the stash", () => {
    expect(landOf(aside)).toMatchObject({ state: "interrupted", step: null });
    expect(landOf(aside)).not.toHaveProperty("setAside");
    expect(head(aside.repo)).toBe(aside.main);
    expect(readFileSync(join(aside.repo, "notes.txt"), "utf8")).toBe("mine\n");
    expect(status(aside.repo)).toBe("M notes.txt");
    expect(git(aside.repo, "stash", "list")).toBe("");
    expect(f.notices(aside.threadId, "land").at(-1)).toMatch(
      /Your changes to notes\.txt are back\.$/,
    );
  });

  it.concurrent("Land, with the user's changes just committed: finishes that commit, never a second one", () => {
    expect(landOf(committed)).toMatchObject({
      state: "interrupted",
      mineCommit: { state: "done", commit: head(committed.repo), parent: committed.main },
    });
    expect(readFileSync(join(committed.repo, "notes.txt"), "utf8")).toBe("mine\n");
    expect(status(committed.repo)).toBe("");
  });

  it.concurrent("Land, with main moved: says it landed, and leaves the worktree and the plan's tick to the user", async () => {
    expect(landOf(landed)).toMatchObject({ state: "landed", step: null, commit: landed.kept });
    expect(leaseOf(landed)).toBe("free");
    expect(head(landed.repo)).toBe(landed.kept);
    expect(status(landed.repo)).toBe("");
    expect(f.notices(landed.threadId, "land").at(-1)).toMatch(/^Landed in main as /);
    expect(landOf(landed).inventory?.kept.map((e) => e.kind)).toContain("worktree");
    expect(existsSync(landed.dir)).toBe(true);
    expect(f.notices(landed.threadId, "info")).toContain(
      "M1 isn't ticked in PLAN.md yet. The engine stopped first.",
    );
    expect(await tickItem(landed)).toBe(head(landed.repo));
  });

  it.concurrent("Land, with the worktree removed: says it landed, and that the worktree is gone", async () => {
    expect(landOf(cleanup)).toMatchObject({ state: "landed", step: null, commit: cleanup.kept });
    expect(head(cleanup.repo)).toBe(cleanup.kept);
    expect(existsSync(cleanup.dir)).toBe(false);
    expect(f.checkoutOf(cleanup.threadId)?.removedAt).toBeTruthy();
    expect(landOf(cleanup).inventory?.removed.map((e) => e.kind)).toContain("worktree");
  });

  it.concurrent("a plan's tick, with the project folder's files moved and not main: ticks the item once", async () => {
    // The window resends the command that got no answer, with the same id.
    const commit = await ticking;

    expect(head(tick.repo)).toBe(commit);
    expect(git(tick.repo, "rev-list", "--count", `${tick.kept}..main`)).toBe("1");
    expect(status(tick.repo)).toBe("");
    expect(readFileSync(join(tick.repo, "PLAN.md"), "utf8")).toBe(PLAN.replace("[ ]", "[x]"));
  });

  it.concurrent("a plan's item, with its worktree half made: makes it again from the same commit, and sends the message once, when released", async () => {
    await f.until("the worktree", () => f.checkoutOf(making.threadId)?.setup !== "pending");
    const checkout = f.checkoutOf(making.threadId);
    expect(checkout).toMatchObject({ setup: "done", baseCommit: makingBase });
    expect(head(checkout?.path ?? "")).toBe(makingBase);
    expect(f.turnRow(making.turnId)).toMatchObject({ status: "queued", delivery: "notSent" });
    expect(f.threadRow(making.threadId)?.hold).toMatchObject({ reason: "engineRestart" });
    expect(sends("claude")).toEqual([]);

    await f.client.call("thread.releaseHold", { threadId: making.threadId });
    await f.openRequest(making.threadId);
    expect(sends("claude")).toHaveLength(1);
    // One worktree besides the project folder: the half-made one isn't left behind.
    expect(worktrees(makingRepo)).toBe(2);
  });

  it.concurrent("Land, with the push landed: never pushes again, and opens the pull request when asked", async () => {
    expect(landOf(push)).toMatchObject({ state: "interrupted", push: { state: "unknown" } });
    expect(leaseOf(push)).toBe("free");
    await f.client.call("land.refresh", { threadId: push.threadId });
    await f.until("the push to be found", () => landOf(push).push?.state === "pushed");

    expect(await land(push, "pr")).toMatchObject({ state: "prOpen", pr: { state: "open" } });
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
    expect(tree.some((p) => p.commandLine.includes("/check-gated.js"))).toBe(true);
    const run = () => f.state.entities.checkRun.get(checkRunId);
    expect(run()).toMatchObject({ status: "cancelled", cancelReason: "engineStopped" });
    expect(leaseOf(check)).toBe("free");

    rmSync(gate(check));
    const again = await f.client.call("checks.run", { threadId: check.threadId });
    checkRunId = (again.result as { checkRunIds: string[] }).checkRunIds[0] ?? "";
    await f.until("the check to pass", () => run()?.status === "passed");
  });

  it.concurrent("Land's own check: Land is interrupted with main as it was, and lands when asked again", async () => {
    expect(tree.some((p) => p.commandLine.includes("/land-check-gated.js"))).toBe(true);
    expect(landOf(landCheck)).toMatchObject({ state: "interrupted", step: null });
    expect(leaseOf(landCheck)).toBe("free");
    expect(head(landCheck.repo)).toBe(landCheck.main);
    expect(status(landCheck.repo)).toBe("");

    rmSync(gate(landCheck));
    expect(await land(landCheck, "merge")).toMatchObject({
      state: "landed",
      checks: { total: 1, failed: [] },
    });
    expect(head(landCheck.repo)).toBe(landCheck.kept);
  });

  it.concurrent("a second opinion, with the reviewer at work: failed, its copy gone, and asked again only by the user", async () => {
    const error = "The engine stopped during the review.";
    expect(opinions()).toMatchObject([{ status: "failed", error }]);
    // One worktree besides the project folder: the attempt's.
    await f.until("the copy to go", () => copies().length === 0);
    expect(worktrees(reviewed.repo)).toBe(2);
    expect(sends("codex")).toEqual([]);

    await askOpinion(reviewed);
    await f.until("the answer", () => opinions().some((r) => r.status === "done"));
    expect(sends("codex")).toHaveLength(1);
  });
});
