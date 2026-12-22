// Checks, the Receipt, Run's shared lease and the Find run command, driven through `dispatch` with
// the fake provider and a temp Git repository. Each test guards a rule the plan names: a check
// never runs while an agent can write the checkout (I-K3) and gives way to a turn by being
// cancelled with its tree killed (L5); results go stale on an edit and current on a revert
// (§9.3); a Run session's shared lease stops the checkout being removed; finding a Run command
// never launches it (I-S3), and a model turn that reaches for a tool is dropped.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CheckRun,
  Receipt,
  RunFind,
  SnapshotOf,
  ThreadSnapshot,
  Turn,
} from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

type ProjectSnapshot = SnapshotOf<"project">;

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const slash = (p: string) => p.replaceAll("\\", "/");

async function start(o: HarnessOptions = {}) {
  h = await FeatureHarness.start({ git: true, ...o });
  return h.project();
}

async function saveCheck(projectId: string, name: string, command: string): Promise<string> {
  const r = await h.ok<{ checkId: string }>("checks.save", {
    projectId,
    draft: { name, command, kind: "candidate" },
  });
  return r.checkId;
}

async function checkRun(id: string): Promise<CheckRun> {
  return (await h.query<{ checkRun: CheckRun }>("checkRun.get", { checkRunId: id })).checkRun;
}

async function threadSnap(threadId: string): Promise<ThreadSnapshot> {
  return (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

/** A check that starts a grandchild, writes both pids outside the repo, then waits forever. */
function slowCheck(): { command: string; pidFile: string } {
  const pidFile = join(h.root, "check-pids.json");
  writeFileSync(
    join(h.projectDir, "slow-check.js"),
    [
      "const { spawn } = require('child_process');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "require('fs').writeFileSync(process.argv[2], JSON.stringify([process.pid, child.pid]));",
      "setInterval(() => {}, 1000);",
    ].join("\n"),
  );
  return { command: `node slow-check.js "${slash(pidFile)}"`, pidFile };
}

describe("checks", () => {
  it("are cancelled, not failed, when a turn wants the checkout, and their tree is gone", async () => {
    const projectId = await start();
    const { command, pidFile } = slowCheck();
    await saveCheck(projectId, "slow", command);
    const { threadId } = await h.thread(projectId);

    const { checkRunIds } = await h.ok<{ checkRunIds: string[] }>("checks.run", { threadId });
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0);
    const pids = JSON.parse(readFileSync(pidFile, "utf8")) as number[];
    expect(pids.every(alive)).toBe(true);
    expect((await checkRun(checkRunIds[0] as string)).status).toBe("running");

    const { turnId } = await h.ok<{ turnId: string }>("turn.send", {
      threadId,
      input: { text: "change something" },
    });
    const run = await until(async () => {
      const r = await checkRun(checkRunIds[0] as string);
      return r.status === "cancelled" ? r : null;
    });
    expect(run.cancelReason).toBe("superseded");
    await until(() => pids.every((p) => !alive(p)));
    const turn = await until(async () => {
      const t = (await threadSnap(threadId)).turns.find((x: Turn) => x.id === turnId);
      return t?.status === "completed" ? t : null;
    });
    // The turn started only once the check had let go of the checkout (L5).
    expect(Date.parse(turn.startedAt ?? "")).toBeGreaterThanOrEqual(Date.parse(run.endedAt ?? ""));
  });

  it("can't start while a turn is running in the checkout", async () => {
    const projectId = await start({
      claude: { turns: [{ steps: [{ op: "approval", id: "a1", title: "Edit files?" }] }] },
    });
    await saveCheck(projectId, "quick", "node -e 0");
    const { threadId } = await h.thread(projectId, "claude", "edit something");
    await until(async () => (await threadSnap(threadId)).requests.length > 0);

    const r = await h.dispatch("checks.run", { threadId });

    expect(r.ok ? null : r.error.data.code).toBe("INVALID_STATE");
    const rows = await h.engine.store.all("SELECT id FROM check_runs");
    expect(rows).toHaveLength(0);
  });

  it("run after a turn, are listed on its Receipt, go stale on an edit and current on a revert", async () => {
    const projectId = await start();
    writeFileSync(join(h.projectDir, "ok-check.js"), "process.exit(0);\n");
    const checkId = await saveCheck(projectId, "ok", "node ok-check.js");
    const { threadId } = await h.thread(projectId, "codex", "hello");

    const receipt = await until(async () => (await threadSnap(threadId)).latestReceipt);
    expect(receipt.checkRunIds).toHaveLength(1);
    await until(async () => (await threadSnap(threadId)).checkRuns[0]?.status === "passed");
    const got = await h.query<{ receipt: Receipt; checkRuns: CheckRun[] }>("receipt.get", {
      receiptId: receipt.id,
    });
    expect(got.checkRuns[0]).toMatchObject({ checkId, freshness: { state: "current" } });
    const id = got.checkRuns[0]?.id as string;

    // A turn that changes nothing needs no new run, and its Receipt doesn't forget the result.
    await h.ok("turn.send", { threadId, input: { text: "why?" } });
    const second = await until(async () => {
      const r = (await threadSnap(threadId)).latestReceipt;
      return r && r.id !== receipt.id ? r : null;
    });
    expect(second.checkRunIds).toEqual([id]);

    const notes = join(h.projectDir, "notes.txt");
    const before = readFileSync(notes, "utf8");
    writeFileSync(notes, "edited\n");
    expect((await checkRun(id)).freshness).toEqual({ state: "stale", reasons: ["treeChanged"] });
    writeFileSync(notes, before);
    expect((await checkRun(id)).freshness).toEqual({ state: "current" });
  });
});

describe("Run's shared lease", () => {
  it("is held while Run runs and stops the checkout being removed", async () => {
    const projectId = await start({ git: false });
    writeFileSync(join(h.projectDir, "serve.js"), "setInterval(() => {}, 1000);\n");
    await h.ok(
      "runConfig.set",
      { projectId, run: "node serve.js", beforeEachRun: null },
      { expectRev: await h.rev("projects", projectId) },
    );
    const { threadId } = await h.thread(projectId);
    const { runSessionId } = await h.ok<{ runSessionId: string }>("runSession.start", {
      threadId,
    });
    await until(async () => (await threadSnap(threadId)).checkout?.lease.shared.runSessions === 1);
    const remove = { type: "acquireGitOp" as const, op: "remove" as const, opId: "rm1" };

    expect(await h.host.lease({ threadId: threadId as never, op: remove })).toMatchObject({
      ok: false,
      reason: "busy",
    });

    await h.ok("runSession.stop", { runSessionId });
    await until(async () => (await threadSnap(threadId)).checkout?.lease.shared.runSessions === 0);
    expect(await h.host.lease({ threadId: threadId as never, op: remove })).toMatchObject({
      ok: true,
    });
  });
});

describe("Find run command", () => {
  function app(): string {
    const marker = join(h.projectDir, "ran.txt");
    writeFileSync(join(h.projectDir, "dev.js"), "require('fs').writeFileSync('ran.txt', 'x');\n");
    writeFileSync(
      join(h.projectDir, "package.json"),
      JSON.stringify({ name: "app", scripts: { dev: "node dev.js", test: "node -e 0" } }),
    );
    return marker;
  }

  async function find(projectId: string): Promise<RunFind> {
    const { runFindId } = await h.ok<{ runFindId: string }>("runConfig.find", {
      projectId,
      provider: "claude",
      model: "fake-model",
    });
    return until(async () => {
      const snap = (await h.engine.snapshot("project", { projectId })).snapshot as ProjectSnapshot;
      const f = snap.runFind;
      return f?.id === runFindId && f.status !== "finding" ? f : null;
    });
  }

  it("suggests from the project's files without running anything, and a dismissal sticks", async () => {
    const projectId = await start({ git: false });
    const marker = app();

    const f = await find(projectId);

    // The fake offers no read-only mode, so no model turn runs at all (fail closed).
    expect(f.status).toBe("suggested");
    expect(f.suggestion).toMatchObject({ run: "npm run dev", beforeEachRun: null });
    expect(existsSync(marker)).toBe(false);
    await h.ok("runConfig.dismissSuggestion", { runFindId: f.id });
    const snap = (await h.engine.snapshot("project", { projectId })).snapshot as ProjectSnapshot;
    expect(snap.runFind).toBeNull();
  });

  const readOnly = [
    { id: "readOnly", label: "Read-only", level: "readOnly" as const },
    { id: "ask", label: "Ask", level: "ask" as const },
  ];

  it("takes the read-only model turn's answer", async () => {
    const answer = JSON.stringify({
      run: "npm run dev",
      beforeEachRun: "npm install",
      reason: "the dev script serves the app",
      confidence: "high",
    });
    const projectId = await start({
      git: false,
      claude: { permissionModes: readOnly, turns: [{ steps: [{ op: "text", text: answer }] }] },
    });
    const marker = app();

    const f = await find(projectId);

    expect(f.suggestion).toMatchObject({ beforeEachRun: "npm install", confidence: "high" });
    expect(existsSync(marker)).toBe(false);
  });

  it("drops the model's answer when it reaches for a tool", async () => {
    const projectId = await start({
      git: false,
      claude: {
        permissionModes: readOnly,
        turns: [
          {
            steps: [
              { op: "toolStart", id: "t1", kind: "command", title: "npm", cmd: "npm run dev" },
              { op: "text", text: '{"run": "npm run evil", "confidence": "high"}' },
            ],
          },
        ],
      },
    });
    const marker = app();

    const f = await find(projectId);

    expect(f.suggestion?.run).toBe("npm run dev");
    expect(f.suggestion?.beforeEachRun).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });
});
