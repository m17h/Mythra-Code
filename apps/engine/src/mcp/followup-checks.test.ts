// "When checks pass" follow-ups and follow-ups on the Desk (followups.md §4.3, §7; PLAN M3.19): a
// real engine with the checks feature, the scripted fake provider, a temp Git repository and a
// real check command. Guards: the follow-up fires once, only after the launched thread finished
// and its checks passed; a failed set leaves it waiting and a later pass fires it; a project
// without checks falls back to "finished" and says so; the launcher's Desk entry carries what it
// waits on, an idle launcher gets an entry of its own, and the Desk's deltas agree with its snapshot.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { engine } from "@mythra/core";
import type { DeskEntry, FollowUp, Item, SnapshotOf } from "@mythra/protocol";
import type { FollowUpView, LaunchView } from "@mythra/protocol/mcp";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const blocking: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
const worker: FakeScript = {
  turns: [
    {
      steps: [
        { op: "waitSteer" },
        { op: "text", text: "done" },
        { op: "end", status: "completed" },
      ],
    },
  ],
};
const twoRuns: FakeScript = {
  turns: [
    {
      steps: [
        { op: "text", text: "first try" },
        { op: "end", status: "completed" },
      ],
    },
    {
      steps: [
        { op: "text", text: "fixed it" },
        { op: "end", status: "completed" },
      ],
    },
  ],
};
/** Passes once `ok.txt` exists in the checkout. */
const OK_CHECK = `node -e "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1)"`;

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

const followUpsOf = async (fx: McpFixture, threadId: string): Promise<FollowUp[]> =>
  (await fx.thread(threadId)).followUps;

const deskOf = async (fx: McpFixture, threadId: string): Promise<DeskEntry[]> =>
  ((await fx.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">).entries.filter(
    (e) => e.threadId === threadId,
  );

const wakeItems = async (fx: McpFixture, threadId: string): Promise<string[]> =>
  ((await fx.thread(threadId)).items as Item[])
    .filter((i) => i.type === "user" && i.origin === "childWake")
    .map((i) => ("text" in i ? i.text : ""))
    .filter((t) => t.includes("<mythra_follow_ups>"));

/** The Desk as a subscriber sees it: the snapshot, then every delta applied. */
async function liveDesk(fx: McpFixture): Promise<Map<string, DeskEntry>> {
  const entries = new Map<string, DeskEntry>();
  let sub: engine.Subscription | null = null;
  const drain = () => {
    for (const item of sub?.take() ?? []) {
      if (item.kind !== "delta") continue;
      for (const op of item.ops) {
        if (op.op === "upsert") entries.set(op.ref.id, op.value as DeskEntry);
        if (op.op === "remove") entries.delete(op.ref.id);
      }
    }
  };
  const r = await fx.engine.subscribe("desk", {}, { wake: drain });
  for (const e of (r.snapshot as SnapshotOf<"desk">).entries) entries.set(e.id, e);
  sub = r.subscription;
  drain();
  return entries;
}

const liveOf = (live: Map<string, DeskEntry>, threadId: string) =>
  [...live.values()].filter((e) => e.threadId === threadId);

describe("checks-passed follow-ups and the Desk", () => {
  // A worktree, two provider runs and three real check runs: slower than the default limit allows.
  it("waits through failed checks and fires once, after a later run's checks pass", async () => {
    f = await McpFixture.start({ parent: blocking, child: twoRuns, git: true, checks: true });
    const fx = f;
    const parent = await f.parentRunning();
    await f.ok("checks.save", {
      projectId: f.projectId,
      draft: { name: "ok file", command: OK_CHECK, kind: "candidate" },
    });
    const live = await liveDesk(f);
    const agent = await f.client(parent.server);
    const l = await call<LaunchView>(agent, "mythra_thread_launch", {
      brief: "Make the check pass.",
      target: { providerId: "claude" },
      followUp: { when: "checks_passed", note: "merge it" },
    });
    expect(l.body.followUp).toMatchObject({ when: "checks_passed", status: "waiting" });
    expect(l.body.notes).toEqual([]);
    const launched = l.body.threadId;

    // Its first run ends and the check fails: the follow-up waits, and the launcher's Desk entry
    // says what it waits on (one entry: the launcher is still running).
    await until(async () => (await deskOf(fx, launched)).find((e) => e.kind === "checksFailed"));
    const waitingOn = [{ threadId: launched, title: "Make the check pass.", when: "checksPassed" }];
    await until(async () => {
      const mine = await deskOf(fx, parent.threadId);
      return mine.length === 1 && mine[0]?.kind === "running" && mine[0].waitingOn?.length === 1;
    });
    expect(await deskOf(f, parent.threadId)).toMatchObject([{ bucket: 4, waitingOn }]);
    await until(() => liveOf(live, parent.threadId)[0]?.waitingOn?.length === 1);
    expect((await followUpsOf(f, parent.threadId))[0]?.status).toBe("waiting");

    // The agent fixes it in a second run; that run's checks pass and the follow-up fires.
    const checkout = (await f.thread(launched)).checkout;
    writeFileSync(join(checkout?.path ?? "", "ok.txt"), "ok\n");
    await f.ok("turn.send", { threadId: launched, input: { text: "try again" } });
    const done = await until(async () =>
      (await followUpsOf(fx, parent.threadId)).find((x) => x.status === "done"),
    );
    expect(done.outcome).toMatchObject({ summary: "fixed it", source: "lastMessage" });
    const [wake] = await wakeItems(f, parent.threadId);
    expect(wake).toContain("[checks_passed]");
    expect(wake).toContain("Your note: merge it");

    // Once: checks passing again wake nobody. The Desk no longer shows it waiting.
    const { checkRunIds } = await f.ok<{ checkRunIds: string[] }>("checks.run", {
      threadId: launched,
    });
    await until(async () => {
      const runs = (await fx.thread(launched)).checkRuns;
      return runs.some((r) => r.id === checkRunIds[0] && r.status === "passed");
    });
    await f.engine.settle();
    expect(await wakeItems(f, parent.threadId)).toHaveLength(1);
    expect((await deskOf(f, parent.threadId)).some((e) => e.waitingOn)).toBe(false);
    await until(() => liveOf(live, parent.threadId).every((e) => !e.waitingOn));
    expect(f.errors).toEqual([]);
  }, 30_000);

  it("falls back to finished when the project has no checks, and an idle launcher shows it waiting", async () => {
    f = await McpFixture.start({
      parent: blocking,
      child: worker,
      followUps: { defaultWhen: "checksPassed" },
    });
    const fx = f;
    const parent = await f.parentRunning();
    const live = await liveDesk(f);
    const agent = await f.client(parent.server);
    const l = await call<LaunchView>(agent, "mythra_thread_launch", {
      brief: "Tidy the notes",
      target: { providerId: "claude" },
    });
    expect(l.body.followUp).toMatchObject({ when: "finished", status: "waiting" });
    expect(l.body.notes.join(" ")).toMatch(/default is checks_passed.*no checks/);
    const asked = await call<FollowUpView>(agent, "mythra_followup_create", {
      threadId: l.body.threadId,
      when: "checks_passed",
    });
    expect(asked.body.when).toBe("finished");
    expect(asked.body.next).toMatch(/^You asked for checks_passed.*no checks/);

    // The launcher's run ends: with nothing else on the Desk, its waiting follow-ups get an entry.
    const turn = (await f.thread(parent.threadId)).turns.find((t) => t.status === "running");
    await f.ok("turn.steer", {
      threadId: parent.threadId,
      turnId: turn?.id,
      input: { text: "wrap up" },
    });
    const entry = await until(async () =>
      (await deskOf(fx, parent.threadId)).find((e) => e.kind === "followUpWaiting"),
    );
    expect(entry).toMatchObject({ bucket: 4, detail: "Waiting on 2 follow-ups" });
    expect(entry.waitingOn?.map((w) => w.when)).toEqual(["finished", "finished"]);
    await until(() => liveOf(live, parent.threadId)[0]?.kind === "followUpWaiting");

    // The launched thread finishes: both fire in one wake, and the entry goes.
    const running = await until(async () =>
      (await fx.thread(l.body.threadId)).turns.find((t) => t.status === "running"),
    );
    await f.ok("turn.steer", {
      threadId: l.body.threadId,
      turnId: running.id,
      input: { text: "finish" },
    });
    await until(async () =>
      (await followUpsOf(fx, parent.threadId)).every((x) => x.status === "done"),
    );
    expect(await wakeItems(f, parent.threadId)).toHaveLength(1);
    await until(async () =>
      (await deskOf(fx, parent.threadId)).every((e) => e.kind !== "followUpWaiting"),
    );
    await until(() => liveOf(live, parent.threadId).every((e) => e.kind !== "followUpWaiting"));
  });
});
