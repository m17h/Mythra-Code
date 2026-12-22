// Done criteria and staleness (M4.1, M4.2; lifecycle.md §9.3 and §9.4) through a real engine: a temp
// Git repository, real checks and a real file watcher. Each test is a way the evidence could lie: a
// verdict that outlives the files or the criterion it judged, a result lost in a crash, one attempt's
// result counting for another, an override that reads as a pass. They share one task and run in
// order, each from where the last one stopped: starting over each time nearly doubled the cost.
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
import { afterAll, describe, expect, it } from "vitest";
import { FeatureHarness, principal, until } from "./test-harness.ts";

let h: FeatureHarness;
afterAll(async () => {
  await h?.close();
});

/** Passes while notes.txt says "good". */
const CHECK = "node check.js";
const notes = (dir: string, text: string) => writeFileSync(join(dir, "notes.txt"), text);

const snap = async (threadId: string) =>
  (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;

const code = async (method: Parameters<typeof h.dispatch>[0], args: unknown, expectRev = 0) => {
  const r = await h.dispatch(method, args, { expectRev });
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
    rev: (criterionId: string) => (sent.get(criterionId) as Criterion).rev,
    /** The freshness of every Receipt and check result. */
    results: () =>
      [...all<Receipt>("rcp_"), ...all<CheckRun>("ckr_")].map((x) => words(x.freshness)).join(" "),
  };
}

const run = (threadId: string) => h.ok("checks.run", { threadId });
async function pin(taskId: string, kind: string, text: string): Promise<string> {
  const { task } = (await h.engine.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;
  const { criterionId } = await h.ok(
    "criteria.pin",
    { taskId, kind, text },
    { expectRev: task.rev },
  );
  return String(criterionId);
}
const history = (criterionId: string) =>
  h.query<{ versions: { text: string }[]; evaluations: CriterionEvaluation[] }>(
    "criteria.history",
    { criterionId },
  );
const checksOf = async (projectId: string) =>
  ((await h.engine.snapshot("project", { projectId })).snapshot as { checks: CheckDefinition[] })
    .checks;

describe("done criteria, on one task", () => {
  let projectId: string;
  let taskId: string;
  let first: string;
  let second: string;
  let c: string;

  it("a verdict holds for the files and the version it judged, and none is ever lost", async () => {
    h = await FeatureHarness.start({ git: true });
    writeFileSync(
      join(h.projectDir, "check.js"),
      `process.exit(require("node:fs").readFileSync("notes.txt", "utf8").includes("good") ? 0 : 1);`,
    );
    notes(h.projectDir, "good\n");
    projectId = await h.project();
    first = (await h.thread(projectId)).threadId;
    taskId = (await snap(first)).thread.taskId;
    const client = await open(taskId);
    c = await pin(taskId, "command", CHECK);
    expect(client.says(c, first)).toBe("none");
    // The agent's turn ends, and its check runs.
    await h.ok("turn.send", { threadId: first, input: { text: "Make the notes good" } });
    await until(() => client.says(c, first) === "passed current met");

    // Nobody asks: the engine sees the edit, and that it was undone. So do the Receipt and the run.
    notes(h.projectDir, "good, more or less\n");
    await until(() => client.says(c, first) === "passed treeChanged");
    expect(client.results()).toBe("treeChanged treeChanged");
    notes(h.projectDir, "good\n");
    await until(() => client.says(c, first) === "passed current met");
    expect(client.results()).toBe("current current");

    // The same words again change nothing; other words are another criterion to prove.
    const edit = (text: string) =>
      h.ok<{ version: number }>("criteria.edit", { criterionId: c, text }, { expectRev: 0 });
    expect((await edit(CHECK)).version).toBe(1);
    expect((await edit(`${CHECK} --strict`)).version).toBe(2);
    await until(() => client.says(c, first) === "passed definitionChanged+criterionChanged");
    // Its check, saved again under a name, is still only this task's (the next test asks for it).
    const check = (await checksOf(projectId)).find((d) => d.state === "approved");
    const draft = { name: "Notes", command: `${CHECK} --strict`, kind: "candidate" };
    await h.ok(
      "checks.save",
      { projectId, checkId: check?.id, draft },
      { expectRev: check?.rev ?? 0 },
    );
    await run(first);
    await until(() => client.says(c, first) === "passed current met");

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

  it("every attempt inherits the criteria and none of the verdicts, and other tasks neither", async () => {
    const client = await open(taskId);
    const target = { provider: "claude", model: "fake-model", permissionMode: "ask" };
    const p = await h.query<HandoffPreview>("handoff.preview", { sourceThreadId: first, target });
    const made = await h.ok(
      "handoff.start",
      {
        sourceThreadId: first,
        previewId: p.previewId,
        sourceTree: p.sourceTree,
        briefing: p.briefing,
        target,
        checkout: "newWorktree",
      },
      { expectRev: (await snap(first)).thread.rev },
    );
    second = String(made.threadId);
    // The check ran after the new attempt's own turn, without a new check or pin.
    await until(() => client.says(c, second) === "passed current met");

    // It breaks what it did, in a worktree of its own. The first one's verdict stands.
    notes((await snap(second)).checkout?.path ?? "", "bad\n");
    await until(() => client.says(c, second) === "passed treeChanged");
    await run(second);
    await until(() => client.says(c, second) === "failed current");
    expect(client.says(c, first)).toBe("passed current met");
    // Its Receipt lists the pass; the Inbox goes by the newer result.
    const desk = (await h.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">;
    expect(desk.entries.find((e) => e.threadId === second)?.kind).toBe("checksFailed");

    // The check belongs to this task: another one's thread doesn't run it, and it can't be pulled
    // away.
    const check = (await checksOf(projectId)).find((d) => d.state === "approved");
    expect(check).toMatchObject({ taskId, command: `${CHECK} --strict` });
    const elsewhere = await h.thread(projectId);
    expect(await code("checks.run", { threadId: elsewhere.threadId })).toContain("noChecks");
    const pulled = await code("checks.remove", { checkId: check?.id }, check?.rev);
    expect(pulled).toContain('"criterion"');
  });

  it("an override never reads as met, dies with the files it accepted, and stays on record", async () => {
    const client = await open(taskId);
    const { checkout } = await snap(second);
    const path = checkout?.path ?? "";
    const liveTree = async () =>
      (await h.query<{ tree: string }>("checkout.liveTree", { threadId: second })).tree;
    const seen = { criterionId: c, threadId: second, tree: await liveTree() };
    const rev = client.rev(c);

    // Only the user decides, and only their own word can be taken back.
    const asAgent = await h.engine.dispatch(
      { ...principal, id: "agent:x", kind: "agent" },
      {
        method: "criteria.override",
        params: {
          cmd: { id: randomUUID(), expectRev: rev },
          args: { ...seen, reason: "trust me" },
        },
      },
    );
    expect(asAgent.ok ? "ok" : asAgent.error.data.code).toBe("FORBIDDEN");
    const accept = () =>
      h.ok("criteria.override", { ...seen, reason: "known flake" }, { expectRev: rev });
    const { evaluationId } = await accept();
    await until(() => client.says(c, second) === "overridden current");
    await h.ok("criteria.revoke", { evaluationId }, { expectRev: rev });
    await until(() => client.says(c, second) === "failed current");
    await accept();

    // Nobody can vouch for files they haven't seen.
    notes(path, "worse\n");
    await until(() => client.says(c, second) === "overridden treeChanged");
    expect(await code("criteria.override", { ...seen, reason: "still" }, rev)).toContain(
      "INVALID_STATE",
    );
    const statement = await pin(taskId, "statement", "The notes are good");
    const signOff = { ...seen, criterionId: statement };
    expect(await code("criteria.signOff", signOff)).toContain("STALE_EVIDENCE");
    await h.ok("criteria.signOff", { ...signOff, tree: await liveTree() }, { expectRev: 0 });
    await until(() => client.says(statement, second) === "signedOff current met");

    // The watcher doesn't hold a removed worktree open. A removed criterion lets go of its check, and
    // what was found on every attempt stays.
    await h.ok(
      "checkout.remove",
      { checkoutId: checkout?.id, discardUncommitted: true },
      { expectRev: (await snap(second)).checkout?.rev ?? 0 },
    );
    await until(() => !existsSync(path));
    await h.ok("criteria.remove", { criterionId: c }, { expectRev: rev });
    expect((await checksOf(projectId)).map((d) => d.state)).toEqual(["disabled", "disabled"]);
    const { evaluations } = await history(c);
    expect(
      evaluations.map((e) => [
        e.threadId === first ? "first" : "second",
        e.criterionVersion,
        e.revokedAt ? "taken back" : e.status,
      ]),
    ).toEqual([
      ["second", 2, "overridden"],
      ["second", 2, "taken back"],
      ["second", 2, "failed"],
      ["second", 2, "passed"],
      ["first", 2, "passed"],
      ["first", 1, "passed"],
    ]);
  });
});
