// Done criteria and staleness (M4.1, M4.2; lifecycle.md §9.3 and §9.4) through a real engine: a temp
// Git repository, real checks and a real file watcher. Each test is a way the evidence could lie: a
// verdict that outlives the files or the criterion it judged, an override that reads as a pass, one
// attempt's result counting for another, a result lost in a crash.
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { engine } from "@mythra/core";
import {
  type CheckDefinition,
  type CheckRun,
  type Criterion,
  type CriterionEvaluation,
  type Freshness,
  type HandoffPreview,
  isMet,
  type Receipt,
  type SnapshotOf,
  type ThreadSnapshot,
  verdictOf,
} from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, principal, until } from "./test-harness.ts";

let h: FeatureHarness;
afterEach(async () => {
  await h?.close();
});

/** Passes while notes.txt says "good". */
const CHECK = "node check.js";
const notes = (dir: string, text: string) => writeFileSync(join(dir, "notes.txt"), text);

/** A trusted Git project with the check's script, and a thread whose first turn has a Receipt. */
async function start(text = "good\n") {
  h = await FeatureHarness.start({ git: true });
  writeFileSync(
    join(h.projectDir, "check.js"),
    `process.exit(require("node:fs").readFileSync("notes.txt", "utf8").includes("good") ? 0 : 1);`,
  );
  notes(h.projectDir, text);
  const projectId = await h.project();
  return { projectId, ...(await thread(projectId)) };
}

async function thread(projectId: string) {
  const { threadId } = await h.thread(projectId, "codex", "Make the notes good");
  await until(async () => (await snap(threadId)).latestReceipt);
  const { taskId } = (await snap(threadId)).thread;
  return { threadId, taskId };
}

const snap = async (threadId: string) =>
  (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;

const code = async (method: Parameters<typeof h.dispatch>[0], args: unknown) => {
  const r = await h.dispatch(method, args, { expectRev: 0 });
  return r.ok ? "ok" : `${r.error.data.code} ${JSON.stringify(r.error.data.details ?? {})}`;
};

const words = (f: Freshness | undefined) =>
  f?.state === "stale" ? f.reasons.join("+") : (f?.state ?? "none");

/** A client with the task open: its first snapshot, then only what the engine sends. */
async function open(taskId: string) {
  const sent = new Map<string, unknown>();
  const all = <T>(prefix: string) =>
    [...sent].flatMap(([id, value]) => (id.startsWith(prefix) ? [value as T] : []));
  let subscription: engine.Subscription | null = null;
  const take = () => {
    for (const item of subscription?.take() ?? []) {
      if (item.kind !== "delta") throw new Error(`unexpected ${item.kind}`);
      for (const op of item.ops) if (op.op === "upsert") sent.set(op.ref.id, op.value);
    }
  };
  const r = await h.engine.subscribe("task", { taskId }, { wake: take });
  const first = r.snapshot as SnapshotOf<"task">;
  for (const list of [first.criteria, first.evaluations, first.receipts, first.checkRuns]) {
    for (const x of list) sent.set(x.id, x);
  }
  subscription = r.subscription;
  take();
  return {
    /** The verdict that counts, as one line: "passed current met". */
    says(criterionId: string, threadId: string): string {
      const c = sent.get(criterionId) as Criterion;
      const v = verdictOf(c, all<CriterionEvaluation>("evl_"), threadId);
      return v ? `${v.status} ${words(v.freshness)}${isMet(c, v) ? " met" : ""}` : "none";
    },
    /** The freshness of every Receipt and check result. */
    results: () =>
      [...all<Receipt>("rcp_"), ...all<CheckRun>("ckr_")].map((x) => words(x.freshness)).join(" "),
  };
}

const run = (threadId: string) => h.ok("checks.run", { threadId });
const pin = async (taskId: string, kind: string, text: string) =>
  (await h.ok("criteria.pin", { taskId, kind, text }, { expectRev: 0 })).criterionId as string;
const history = (criterionId: string) =>
  h.query<{ versions: { text: string }[]; evaluations: CriterionEvaluation[] }>(
    "criteria.history",
    { criterionId },
  );
const checksOf = async (projectId: string) =>
  ((await h.engine.snapshot("project", { projectId })).snapshot as { checks: CheckDefinition[] })
    .checks;

describe("done criteria", () => {
  it("a verdict holds for the files and the version it judged, and none is ever lost", async () => {
    const { taskId, threadId } = await start();
    const client = await open(taskId);
    const c = await pin(taskId, "command", CHECK);
    expect(client.says(c, threadId)).toBe("none");
    await run(threadId);
    await until(() => client.says(c, threadId) === "passed current met");

    // Nobody asks: the engine sees the edit, and that it was undone. So do the Receipt and the run.
    notes(h.projectDir, "good, more or less\n");
    await until(() => client.says(c, threadId) === "passed treeChanged");
    expect(client.results()).toBe("treeChanged treeChanged");
    notes(h.projectDir, "good\n");
    await until(() => client.says(c, threadId) === "passed current met");
    expect(client.results()).toBe("current current");

    // The same words again change nothing; other words are another criterion to prove.
    const edit = (text: string) =>
      h.ok<{ version: number }>("criteria.edit", { criterionId: c, text }, { expectRev: 0 });
    expect((await edit(CHECK)).version).toBe(1);
    expect((await edit(`${CHECK} --strict`)).version).toBe(2);
    await until(() => client.says(c, threadId) === "passed definitionChanged+criterionChanged");
    await run(threadId);
    await until(() => client.says(c, threadId) === "passed current met");

    // A crash before the verdict was written: it's there again after the restart.
    await h.engine.store.transact({
      writes: [{ sql: "DELETE FROM criterion_evaluations WHERE criterion_version = 2" }],
    });
    await h.restart();
    const after = await until(async () => {
      const got = await history(c);
      return got.evaluations.length === 2 ? got : null;
    });
    expect(after.versions.map((v) => v.text)).toEqual([`${CHECK} --strict`, CHECK]);
    expect(after.evaluations.map((e) => [e.criterionVersion, e.freshness.state])).toEqual([
      [2, "current"],
      [1, "stale"],
    ]);
  });

  it("an override never reads as met, and only the user's own word can be taken back", async () => {
    const { taskId, threadId } = await start("bad\n");
    const client = await open(taskId);
    const c = await pin(taskId, "command", CHECK);
    await run(threadId);
    await until(() => client.says(c, threadId) === "failed current");
    const { tree } = await h.query<{ tree: string }>("checkout.liveTree", { threadId });

    // A command is proven, never signed off; an agent does neither.
    const on = { criterionId: c, threadId, tree };
    expect(await code("criteria.signOff", on)).toBe('INVALID_STATE {"state":"command"}');
    const asAgent = await h.engine.dispatch(
      { ...principal, id: "agent:x", kind: "agent" },
      {
        method: "criteria.override",
        params: { cmd: { id: randomUUID(), expectRev: 0 }, args: { ...on, reason: "trust me" } },
      },
    );
    expect(asAgent.ok ? "ok" : asAgent.error.data.code).toBe("FORBIDDEN");

    const accept = () =>
      h.ok("criteria.override", { ...on, reason: "known flake" }, { expectRev: 0 });
    const { evaluationId } = await accept();
    await until(() => client.says(c, threadId) === "overridden current");
    await h.ok("criteria.revoke", { evaluationId }, { expectRev: 0 });
    await until(() => client.says(c, threadId) === "failed current");

    // Nor is it offered for files the user hasn't seen, and it dies with the files it accepted.
    await accept();
    notes(h.projectDir, "worse\n");
    await until(() => client.says(c, threadId) === "overridden treeChanged");
    expect(await code("criteria.override", { ...on, reason: "still" })).toContain("INVALID_STATE");
    const statement = await pin(taskId, "statement", "The notes are good");
    const signOff = { criterionId: statement, threadId, tree };
    expect(await code("criteria.signOff", signOff)).toContain("STALE_EVIDENCE");
    const now = await h.query<{ tree: string }>("checkout.liveTree", { threadId });
    await h.ok("criteria.signOff", { ...signOff, tree: now.tree }, { expectRev: 0 });
    await until(() => client.says(statement, threadId) === "signedOff current met");
    expect((await history(c)).evaluations.map((e) => [e.status, !!e.revokedAt])).toEqual([
      ["overridden", false],
      ["overridden", true],
      ["failed", false],
    ]);
  });

  it("every attempt inherits the criteria and none of the verdicts, and other tasks neither", async () => {
    const { projectId, taskId, threadId } = await start();
    const client = await open(taskId);
    const c = await pin(taskId, "command", CHECK);
    await run(threadId);
    await until(() => client.says(c, threadId) === "passed current met");

    // The second attempt, in a worktree of its own, breaks it; the first one's verdict stands.
    const target = { provider: "claude", model: "fake-model", permissionMode: "ask" };
    const p = await h.query<HandoffPreview>("handoff.preview", {
      sourceThreadId: threadId,
      target,
    });
    const { rev } = (await snap(threadId)).thread;
    const second = await h.ok(
      "handoff.start",
      {
        sourceThreadId: threadId,
        previewId: p.previewId,
        sourceTree: p.sourceTree,
        briefing: p.briefing,
        target,
        checkout: "newWorktree",
      },
      { expectRev: rev },
    );
    const other = String(second.threadId);
    // It ran after the new attempt's own turn, without a new check or pin.
    await until(() => client.says(c, other) === "passed current met");
    const checkout = (await snap(other)).checkout;
    const path = checkout?.path ?? "";
    notes(path, "bad\n");
    await until(() => client.says(c, other) === "passed treeChanged");
    await run(other);
    await until(() => client.says(c, other) === "failed current");
    expect(client.says(c, threadId)).toBe("passed current met");

    // The check belongs to this task: another thread doesn't run it, and it can't be pulled away.
    const [check] = await checksOf(projectId);
    expect(check).toMatchObject({ taskId, command: CHECK, state: "approved" });
    const elsewhere = await thread(projectId);
    expect(await code("checks.run", { threadId: elsewhere.threadId })).toContain("noChecks");
    expect(await code("checks.remove", { checkId: check?.id })).toContain('"criterion"');

    // A removed worktree isn't held open by the watcher, and its verdict still describes its files.
    await h.ok(
      "checkout.remove",
      { checkoutId: checkout?.id, discardUncommitted: true },
      { expectRev: (await snap(other)).checkout?.rev ?? 0 },
    );
    await until(() => !existsSync(path));

    await h.ok("criteria.remove", { criterionId: c }, { expectRev: 0 });
    expect((await checksOf(projectId))[0]?.state).toBe("disabled");
    expect((await history(c)).evaluations).toHaveLength(3);
  });
});
