// "Send now" on a queued message (`queue.steer`, lifecycle.md Q13–Q17): one claim-once command that
// steers the entry into the running turn. Retried, it never sends twice; refused, the entry stays
// queued and later runs as its own turn, never lost.
import { randomUUID } from "node:crypto";
import type { QueueEntry } from "@mythra/protocol";
import { hold, turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { Harness, until } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function runningWithQueued(): Promise<{ threadId: string; turnId: string; q: QueueEntry }> {
  const x = h as Harness;
  const { threadId, turnId } = await x.newThread(await x.project(), "first");
  await until(async () => (await x.turn(threadId, turnId as string)).status === "running");
  const rev = (await x.thread(threadId)).thread.rev;
  const { queueEntryId } = await x.ok(
    "turn.send",
    { threadId, input: { text: "and also this" } },
    { expectRev: rev },
  );
  const q = (await x.thread(threadId)).queue.find((e) => e.id === queueEntryId) as QueueEntry;
  return { threadId, turnId: turnId as string, q };
}

const userTexts = async (threadId: string) =>
  (await (h as Harness).thread(threadId)).items.flatMap((i) => (i.type === "user" ? [i.text] : []));

describe("queue.steer", () => {
  it("steers a queued message into the running turn once, however often it's retried", async () => {
    h = await Harness.start({
      turns: [turn().text("working").step({ op: "waitSteer" }).text("got it").end()],
    });
    const { threadId, turnId, q } = await runningWithQueued();
    const id = randomUUID();
    const args = { queueEntryId: q.id };
    const first = await h.dispatch("queue.steer", args, { id, expectRev: q.rev });
    const again = await h.dispatch("queue.steer", args, { id, expectRev: q.rev });
    expect(first.ok && first.result).toMatchObject({ result: { via: "steer", turnId } });
    expect(again.ok && again.result).toMatchObject({ duplicate: true });
    // A second press is a new command id on a stale revision: refused, nothing sent.
    const second = await h.dispatch("queue.steer", args, { expectRev: q.rev });
    expect(second.ok).toBe(false);

    await until(async () => (await h?.turn(threadId, turnId))?.status === "completed");
    const entry = await until(async () =>
      (await h?.thread(threadId))?.queue.length === 0
        ? h?.engine.store.get<{ doc: string }>("SELECT doc FROM queue_entries WHERE id = ?", [q.id])
        : null,
    );
    expect(JSON.parse(entry.doc)).toMatchObject({ state: "dispatched", dispatchedTurnId: turnId });
    expect(JSON.parse(entry.doc)).not.toHaveProperty("steer");
    expect(h.counts.steers).toBe(1);
    expect(h.counts.sends).toBe(1);
    expect(await userTexts(threadId)).toEqual(["first", "and also this"]);
  });

  it("keeps the message queued when the provider refuses the steer, then runs it as its own turn", async () => {
    const first = hold();
    h = await Harness.start({
      turns: [turn().step(first.step).text("first done").end(), turn().text("second done").end()],
      caps: { steerReply: "refuse" },
    });
    const { threadId, turnId, q } = await runningWithQueued();
    await h.ok("queue.steer", { queueEntryId: q.id }, { expectRev: q.rev });
    const notice = await until(async () =>
      (await h?.thread(threadId))?.items.find((i) => i.type === "notice"),
    );
    expect(notice).toMatchObject({ text: expect.stringMatching(/still queued/) });
    first.release();

    const next = await until(async () =>
      (await h?.thread(threadId))?.turns.find(
        (t) => t.origin === "queue" && t.status === "completed",
      ),
    );
    expect(next).toMatchObject({ queueEntryId: q.id, input: { text: "and also this" } });
    expect((await h.turn(threadId, turnId)).status).toBe("completed");
    expect(h.counts.steers).toBe(1);
    expect(h.counts.sends).toBe(2);
    expect(await userTexts(threadId)).toEqual(["first", "and also this"]);
  });
});
