// A run's end used to reach the user up to four times: the shell took every Desk change of it (the
// turn ended, its checks began, one failed, the last ended) for news. The engine now says once that
// the work is over. `fixtures/v1/shell/desk-runs.json` is what these two runs send, with other ids:
// the shell's own test replays it and expects one notification a run (src-tauri/src/attention.rs).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { engine } from "@mythra/core";
import type { DeskEntry, FinishedWork, SnapshotOf, ThreadSnapshot } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

const FIXTURE = join(
  import.meta.dirname,
  "../../../../packages/protocol/fixtures/v1/shell/desk-runs.json",
);

let h: FeatureHarness;
afterEach(async () => {
  await h?.close();
});

/** An op on the `desk` topic. */
type Op =
  | { op: "upsert"; ref: { type: "deskEntry"; id: string }; value: DeskEntry }
  | { op: "upsert"; ref: { type: "finishedWork"; id: string }; value: FinishedWork }
  | { op: "remove"; ref: { type: "deskEntry"; id: string } };

/** Every batch the `desk` topic sends from here on, as the shell gets them. */
async function deskBatches(): Promise<Op[][]> {
  const batches: Op[][] = [];
  let sub: engine.Subscription | null = null;
  const wake = () => {
    for (const x of sub?.take() ?? []) if (x.kind === "delta") batches.push(x.ops as Op[]);
  };
  sub = (await h.engine.subscribe("desk", {}, { wake })).subscription;
  return batches;
}

const ended = (batches: Op[][]) =>
  batches
    .flat()
    .flatMap((o) =>
      o.op === "upsert" && o.ref.type === "finishedWork" ? [o.value as FinishedWork] : [],
    );

/** What a batch does, without ids and times. */
const shape = (ops: Op[]) =>
  ops.map((o) => {
    if (o.op === "remove") return `remove ${o.ref.id.split(":")[0]}`;
    return `${"kind" in o.value ? o.value.kind : o.value.outcome}: ${o.value.detail}`;
  });

/** Waits until the run's Receipt is written, its checks have ended, and all that follows is sent. */
async function over(threadId: string, turnId: string | null): Promise<void> {
  await until(async () => {
    const { snapshot } = await h.engine.snapshot("thread", { threadId });
    const { latestReceipt, checkRuns } = snapshot as ThreadSnapshot;
    return latestReceipt?.turnId === turnId && checkRuns.every((r) => r.endedAt);
  });
  await h.engine.settle();
}

describe("the end of a run", () => {
  it("is announced under the run's own id: after its last check, or at its first failure", async () => {
    h = await FeatureHarness.start({ git: true });
    const projectId = await h.project();
    const unlessBroken = `"${process.execPath}" -e "process.exit(require('fs').existsSync('broken') ? 1 : 0)"`;
    for (const [name, command] of [
      ["tests", unlessBroken],
      ["types", `"${process.execPath}" -e 0`],
    ]) {
      await h.ok("checks.save", { projectId, draft: { name, command, kind: "candidate" } });
    }

    const batches = await deskBatches();
    const { threadId, turnId } = await h.thread(projectId, "codex", "Fix the login redirect");
    await over(threadId, turnId);
    const passing = batches.splice(0);
    expect(ended(passing).map((w) => [w.id, w.outcome])).toEqual([[turnId, "completed"]]);

    writeFileSync(join(h.projectDir, "broken"), "");
    const next = await h.ok("turn.send", { threadId, input: { text: "And the other one" } });
    await over(threadId, next.turnId as string);
    const failing = batches.splice(0);
    const failure = { id: next.turnId, outcome: "checksFailed", detail: "1 of 2 checks failed" };
    expect(ended(failing)).toMatchObject([failure, failure]);

    const runs = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, Op[][]>;
    expect(passing.map(shape)).toEqual(runs.checksPass?.map(shape));
    expect(failing.map(shape)).toEqual(runs.checkFails?.map(shape));

    // Checks started by hand are news of their own.
    const { checkRunIds } = await h.ok<{ checkRunIds: string[] }>("checks.run", { threadId });
    const byHand = await until(() => ended(batches)[0]);
    expect(byHand).toMatchObject({ ...failure, id: checkRunIds.at(-1) });
    expect(h.errors).toEqual([]);
  });

  it("is in the next snapshot for a client that wasn't there", async () => {
    h = await FeatureHarness.start();
    const { turnId } = await h.thread(await h.project(), "codex", "Say hello");
    const snapshot = async () =>
      (await h.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">;
    const work = await until(async () => (await snapshot()).finished?.[0]);
    expect(work).toMatchObject({ id: turnId, outcome: "completed", detail: "" });
  });
});
