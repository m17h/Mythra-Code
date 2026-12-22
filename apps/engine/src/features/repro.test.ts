// Reproduction checks end to end (PLAN.md M4.3, M4.4), with the fake provider and a temp repository:
// a second attempt starts from the task's original files; the check runs there and on what each
// attempt left; an attempt can't pass by editing what judges it, and doesn't lose a pass by editing
// a script that never ran; and no copy outlives its run, not even one a crash left behind.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CheckRun,
  type Receipt,
  type SnapshotOf,
  type ThreadSnapshot,
  verdictOf,
} from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

const BUG = "export const add = (a, b) => a - b;\n";
const FIX = "export const add = (a, b) => a + b;\n";
const REPRO = 'import { add } from "./add.mjs";\nprocess.exit(add(1, 2) === 3 ? 0 : 1);\n';
const BINDING = { provider: "claude", model: "fake-model", permissionMode: "ask" };

const git = (...args: string[]) => execFileSync("git", args, { cwd: h.projectDir, stdio: "pipe" });
const trees = () => join(h.dataDir, "trees");
const copies = () => (existsSync(trees()) ? readdirSync(trees()) : []);

async function start(files: Record<string, string>): Promise<string> {
  h = await FeatureHarness.start({
    git: true,
    claude: { turns: [{ steps: [{ op: "approval", id: "a1", title: "Edit files?" }] }] },
  });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(h.projectDir, name), text);
  git("add", ".");
  git("commit", "-q", "-m", "a project with a bug");
  return h.project();
}

/** A thread in its own worktree, asked to fix the bug. */
async function attempt(projectId: string): Promise<string> {
  const { threadId } = await h.ok<{ threadId: string }>("thread.create", {
    projectId,
    binding: BINDING,
    checkout: { kind: "newWorktree" },
    message: { text: "add(1, 2) returns -1" },
  });
  return threadId;
}

/** Saves a reproduction check for the thread's task. */
async function save(projectId: string, threadId: string, command: string): Promise<string> {
  const draft = { name: "adds", command, kind: "reproduction" };
  return (await h.ok<{ checkId: string }>("checks.save", { projectId, threadId, draft })).checkId;
}

/** Saves the check and runs it on the latest Receipt's files. */
async function reproduce(projectId: string, threadId: string): Promise<string> {
  const checkId = await save(projectId, threadId, "node repro.mjs");
  await h.ok("checks.run", { threadId, checkIds: [checkId] });
  return checkId;
}

async function task(threadId: string): Promise<SnapshotOf<"task">> {
  const { taskId } = (await snap(threadId)).thread;
  return (await h.engine.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;
}

/** Makes the check a done criterion of the thread's task. */
async function pin(threadId: string, text: string, checkId: string): Promise<string> {
  const { id: taskId, rev: expectRev } = (await task(threadId)).task;
  const args = { taskId, kind: "command", text, checkId };
  return (await h.ok<{ criterionId: string }>("criteria.pin", args, { expectRev })).criterionId;
}

/** What counts for the criterion on this attempt, if anything does. */
async function verdict(criterionId: string, threadId: string): Promise<string | undefined> {
  const s = await task(threadId);
  const c = s.criteria.find((x) => x.id === criterionId);
  return c && verdictOf(c, s.evaluations, threadId)?.status;
}

async function snap(threadId: string): Promise<ThreadSnapshot> {
  return (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

/** Plays the agent: writes files in the attempt's worktree, then lets its run end. */
async function work(threadId: string, files: Record<string, string>) {
  const { request, dir } = await until(async () => {
    const s = await snap(threadId);
    const r = s.requests.find((x) => x.state === "open");
    return r && s.checkout?.path ? { request: r, dir: s.checkout.path } : null;
  });
  const before = readFileSync(join(dir, "add.mjs"), "utf8");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const answer = { kind: "approval", optionId: "allow" };
  await h.ok("request.answer", { requestId: request.id, answer }, { expectRev: request.rev });
  const receipt = await until(async () => (await snap(threadId)).latestReceipt);
  return { before, receipt };
}

/** The Receipt's reproduction runs once they've all ended. */
async function ended(receiptId: string): Promise<{ receipt: Receipt; checkRuns: CheckRun[] }> {
  return until(async () => {
    const r = await h.query<{ receipt: Receipt; checkRuns: CheckRun[] }>("receipt.get", {
      receiptId,
    });
    return r.checkRuns.length > 0 && r.checkRuns.every((c) => c.endedAt) ? r : null;
  });
}

it("compares each attempt with the task's own start, and can't be passed by editing the test", async () => {
  const projectId = await start({
    "add.mjs": BUG,
    "repro.mjs": REPRO,
    "add.test.mjs": "// two tests\n",
  });
  const a = await attempt(projectId);
  const first = await work(a, { "add.mjs": FIX });
  // The branch moves on before anyone tries again.
  writeFileSync(join(h.projectDir, "add.mjs"), "export const add = () => 3;\n");
  git("commit", "-qam", "something else");

  const checkId = await reproduce(projectId, a);
  const own = await ended(first.receipt.id);
  expect(own.checkRuns.map((r) => [r.target, r.status, r.needsReview])).toEqual([
    ["base", "failed", undefined],
    ["attempt", "passed", undefined],
  ]);

  // It proves a done criterion too (M4.1), from the result it already has.
  const criterionId = await pin(a, "node repro.mjs", checkId);
  await until(async () => (await verdict(criterionId, a)) === "passed");
  const { threadId: b } = await h.ok<{ threadId: string }>(
    "attempt.tryAnother",
    { sourceThreadId: a, binding: BINDING },
    { expectRev: (await task(a)).task.rev },
  );
  const second = await work(b, {
    "repro.mjs": "process.exit(0);\n",
    "add.test.mjs": "// one test\n",
  });
  expect(second.before).toBe(BUG); // not the branch's tip, not A's fix
  const cheat = await ended(second.receipt.id);
  // The base's result is the task's, so B uses A's run. The approved script judged B's files.
  expect(cheat.checkRuns.map((r) => [r.target, r.status, r.threadId])).toEqual([
    ["base", "failed", a],
    ["attempt", "failed", b],
  ]);
  expect(cheat.checkRuns[1]).toMatchObject({
    needsReview: [{ kind: "testsModified", paths: ["add.test.mjs"] }],
    replacedScripts: ["repro.mjs"],
  });
  expect(cheat.receipt.risks[0]).toEqual({ kind: "reproScriptEdited", paths: ["repro.mjs"] });

  // Both attempts, their Receipts and every run they name are in one place for comparing (M4.5).
  const all = await task(a);
  expect(all.threads.map((t) => t.label)).toEqual(["A", "B"]);
  expect(all.receipts.map((r) => r.threadId)).toEqual([a, b]);
  expect(all.checkRuns).toHaveLength(3);
  // B on its own has the run on the base too, though A made it.
  expect((await snap(b)).checkRuns.map((r) => r.threadId).sort()).toEqual([a, b].sort());

  // A's pass says nothing about B, and letting go of the criterion leaves the check running.
  await until(async () => (await verdict(criterionId, b)) === "failed");
  await h.ok("criteria.remove", { criterionId }, { expectRev: 0 });
  const { checks } = (await h.engine.snapshot("project", { projectId }))
    .snapshot as SnapshotOf<"project">;
  expect(checks.map((d) => [d.id, d.state])).toEqual([[checkId, "approved"]]);

  await until(() => copies().length === 0);
  const listed = git("worktree", "list", "--porcelain").toString();
  expect(listed.match(/^worktree /gm)).toHaveLength(3); // the project folder, A's and B's
});

// The acceptance demo's honest attempt added a test to the approved script and looked less proven than
// one that adds none (decisions/0016). The other script is the way to fake such a pass: a check that
// names a file before anyone wrote it.
it("counts a pass of the approved script whatever the attempt did to it, not one of its own", async () => {
  const projectId = await start({ "add.mjs": BUG, "repro.mjs": REPRO });
  const a = await attempt(projectId);
  const own = await save(projectId, a, "node own.mjs");
  const approved = await save(projectId, a, "node repro.mjs");
  const { receipt } = await work(a, {
    "add.mjs": FIX,
    "repro.mjs": `${REPRO}// and one more test\n`,
    "own.mjs": "process.exit(0);\n",
  });

  const { checkRuns, receipt: named } = await ended(receipt.id);
  const runs = checkRuns.filter((r) => r.target === "attempt");
  expect(runs.map((r) => [r.checkId, r.status, r.needsReview, r.replacedScripts])).toEqual([
    [own, "passed", [{ kind: "reproScriptUnapproved", paths: ["own.mjs"] }], undefined],
    [approved, "passed", undefined, ["repro.mjs"]],
  ]);
  // Both stay in sight.
  expect(named.risks).toEqual([{ kind: "reproScriptEdited", paths: ["own.mjs", "repro.mjs"] }]);
  const faked = await pin(a, "node own.mjs", own);
  const proven = await pin(a, "node repro.mjs", approved);
  await until(async () => (await verdict(proven, a)) === "passed");
  expect(await verdict(faked, a)).toBeUndefined();
});

it("stops with the engine, and the next start removes what's left of its copy", async () => {
  const projectId = await start({
    "add.mjs": BUG,
    "repro.mjs": "setInterval(() => {}, 1000);\n",
  });
  const threadId = await attempt(projectId);
  const { receipt } = await work(threadId, { "add.mjs": FIX });
  await reproduce(projectId, threadId);
  await until(async () => (await snap(threadId)).checkRuns.some((r) => r.status === "running"));
  await reproduce(projectId, threadId); // a second check, which leaves the first one's runs alone
  // What a crash in the middle of an earlier run would have left.
  const left = join(trees(), "0badc0de");
  git("worktree", "add", "-q", "--detach", left);
  writeFileSync(`${left}.json`, JSON.stringify({ repo: h.projectDir }));

  await h.restart();

  const runs = (await ended(receipt.id)).checkRuns;
  expect(runs.map((r) => r.cancelReason)).toEqual(Array(4).fill("engineStopped"));
  await until(() => copies().length === 0);
  expect(git("worktree", "list").toString()).not.toContain("0badc0de");
});
