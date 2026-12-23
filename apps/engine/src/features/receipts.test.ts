// What a Receipt says besides its evidence.
//
// Keep's draft subject (product.md §2.9). QA found Keep drafting the first message cut off at 72
// characters ("Add a subtract(a, b) function to math.js next to add, then run `node -e…") while the
// thread had a generated title: the thread's own title wins, and the request's first line is only
// the fallback for a thread without one.
//
// The agent's words, and the user's (acceptance demo, points 11 and 12). "Agent says" was empty on
// every Receipt, though each run ended with a message that said what it did, one with a question. And
// nothing said that one of two attempts had been told more than the other.
import type { AttemptTotals, Task, ThreadSnapshot } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { keepMessage, keepSubject } from "./receipts.ts";
import { FeatureHarness, until } from "./test-harness.ts";

const LINE = "Add a subtract(a, b) function to math.js next to add, then run `node -e` to check it";
const task = {
  title: LINE,
  request: { itemId: "item-1", text: `${LINE}\nThen tell me what it printed.` },
} as Pick<Task, "title" | "request">;

describe("keepSubject", () => {
  it("drafts the thread's own title, not the first message cut off", () => {
    const generated = {
      title: "Add subtract function to math.js",
      titleSource: "generated",
    } as const;
    expect(keepMessage(keepSubject(generated, task), null)).toBe(
      "Add subtract function to math.js\n",
    );
    const renamed = { title: "Subtract in math.js", titleSource: "user" } as const;
    expect(keepSubject(renamed, task)).toBe("Subtract in math.js");
  });

  it("falls back to the request's first line while the thread has no title of its own", () => {
    const first = { title: LINE.slice(0, 80), titleSource: "firstMessage" } as const;
    expect(keepSubject(first, task)).toBe(LINE);
    expect(keepSubject({ title: "", titleSource: "generated" }, task)).toBe(LINE);
    expect(keepSubject({ title: "New thread", titleSource: "placeholder" }, undefined)).toBe(
      "New thread",
    );
  });
});

describe("what the agent and the user said", () => {
  let h: FeatureHarness;
  afterEach(async () => {
    await h?.close();
  });

  it("has the agent's last message without a report, and what it was told on the way", async () => {
    h = await FeatureHarness.start({
      git: true,
      codex: {
        turns: [
          turn()
            .text("Looking at the test.")
            .step({ op: "waitSteer" })
            .text("Done.\n\nWhich of the two tests should stay?\n"),
          turn().text("Both, then.").step({ op: "waitSteer" }).text("Reported."),
        ],
      },
    });
    const { threadId } = await h.thread(await h.project(), "codex", "Fix the lost cent");
    const snap = async () =>
      (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
    const saying = (text: string) =>
      until(async () =>
        (await snap()).items.some((i) => i.type === "assistant" && i.text === text),
      );
    const steer = async (text: string) => {
      const turnId = (await snap()).thread.activeTurnId;
      await h.ok("turn.steer", { threadId, turnId, input: { text } });
    };
    const told = async () => {
      const { taskId } = (await snap()).thread;
      const r = await h.query<{ attempts: AttemptTotals[] }>("attempt.totals", { taskId });
      return r.attempts[0]?.instructions?.map((i) => i.text);
    };

    await saying("Looking at the test.");
    await steer("Put the bug back");
    const first = await until(async () => (await snap()).latestReceipt);
    expect(first).toMatchObject({
      agentReport: null,
      lastMessage: { text: "Done.\n\nWhich of the two tests should stay?", truncated: false },
    });
    // Its words are no commit message: Keep's draft has the subject alone.
    expect(first.keepMessage).toBe("Fix the lost cent\n");
    expect(await told()).toEqual(["Put the bug back"]);

    // A report is what it says, whatever comes after it. Words that aren't the user's don't count.
    await h.ok("turn.send", { threadId, input: { text: "Keep both" } });
    await saying("Both, then.");
    const { thread, turns } = await snap();
    await h.engine.agent.report(
      {
        threadId: thread.id,
        generation: turns.at(-1)?.runtime.generation ?? 0,
        depth: 0,
        maxDepth: 1,
        ceiling: "ask",
      },
      { summary: "Kept both.", verified: [], notVerified: [], risks: [], followUps: [] },
    );
    const wake = {
      ...{ id: "itm_0WAKE", threadId, turnId: thread.activeTurnId, seq: 999, type: "user" },
      ...{ at: new Date().toISOString(), text: "A sub-agent ended", attachments: [] },
      origin: "childWake",
    };
    await h.engine.store.transact({
      writes: [
        {
          sql: `INSERT INTO items (id, thread_id, turn_id, seq, type, at, body)
            VALUES (?, ?, ?, ?, 'user', ?, ?)`,
          params: [wake.id, threadId, wake.turnId, wake.seq, wake.at, JSON.stringify(wake)],
        },
      ],
    });
    await steer("x".repeat(1_200));
    const second = await until(async () => {
      const r = (await snap()).latestReceipt;
      return r?.id === first.id ? null : r;
    });
    expect(second.agentReport?.summary).toBe("Kept both.");
    expect(second.lastMessage).toBeUndefined();
    expect(await told()).toEqual(["Put the bug back", "Keep both", "x".repeat(1_000)]);
  });
});
