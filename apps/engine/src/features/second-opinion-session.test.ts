// What a reviewer may do (lifecycle.md §9.6, I-O1 and I-O2), against a made-up session: whatever it
// asks for is refused, an edit that went through ends it, and nothing is sent that the user didn't
// agree to or already took back.
import type { engine } from "@mythra/core";
import type { NormalizedEvent, ProviderAnswer, ProviderSession } from "@mythra/provider-kit";
import { expect, it } from "vitest";
import { Reviewer } from "./second-opinion-session.ts";

const RUN = { billing: "subscription" } as const;
const text = (delta: string): NormalizedEvent => ({
  type: "text.delta",
  channel: "assistant",
  itemId: "m1",
  delta,
});
const DONE: NormalizedEvent = { type: "turn.ended", status: "completed" };

/** A session that plays `events`, and what the reviewer did with it. */
function session(events: NormalizedEvent[]) {
  const did = { sent: [] as string[], answers: [] as ProviderAnswer[], read: 0, closed: 0 };
  const fake = {
    init: { auth: { billing: "subscription", label: "Plan" } },
    async *send(input: { text: string }) {
      did.sent.push(input.text);
      for (const e of events) {
        did.read++;
        yield e;
      }
    },
    respond: async (_id: string, answer: ProviderAnswer) => void did.answers.push(answer),
    close: async () => void did.closed++,
  } as unknown as ProviderSession;
  const open = async (): Promise<engine.OpenedSession> => ({ session: fake });
  return { did, open };
}

it("denies what it asks for, tells it that nobody answers questions, and lets it finish", async () => {
  const s = session([
    {
      type: "request.opened",
      requestId: "r1",
      prompt: { kind: "approval", title: "Edit a.ts?", action: "fileChange" },
      options: [
        { id: "yes", label: "Allow", kind: "allowOnce" },
        { id: "no", label: "Deny", kind: "deny" },
      ],
    },
    {
      type: "request.opened",
      requestId: "r2",
      prompt: {
        kind: "question",
        questions: [{ id: "q1", text: "Which one?", options: [], multiSelect: false }],
      },
      options: [],
    },
    { type: "request.unsupported", requestId: "r3", method: "write" },
    text("Fine "),
    text("by me."),
    DONE,
  ] as NormalizedEvent[]);
  const reviewer = new Reviewer();
  expect(await reviewer.ask(RUN, s.open, "Look")).toBeNull();
  expect(s.did.answers).toMatchObject([
    { kind: "approval", optionId: "no" },
    { kind: "question", answers: [{ questionId: "q1", optionIds: [] }] },
  ]);
  expect(reviewer).toMatchObject({ refused: 2, messages: ["Fine by me."] });
  expect(s.did).toMatchObject({ sent: ["Look"], closed: 1 });
});

it("stops at the first edit that went through, wherever the file is", async () => {
  const edit = (id: string, status: "done" | "failed") =>
    [
      { type: "tool.started", itemId: id, tool: "edit", title: "a.ts" },
      { type: "tool.completed", itemId: id, status },
    ] as NormalizedEvent[];
  const s = session([...edit("e1", "failed"), text("Hm."), ...edit("e2", "done"), DONE]);
  const reviewer = new Reviewer();
  expect(await reviewer.ask(RUN, s.open, "Look")).toMatch(/edited a file/);
  expect(s.did).toMatchObject({ read: 5, closed: 1 });
  expect(reviewer.messages).toEqual(["Hm."]);
});

it("sends nothing once it was cancelled, or when someone else would pay", async () => {
  const other = session([DONE]);
  const paid = new Reviewer();
  expect(await paid.ask({ billing: "apiKey" }, other.open, "Look")).toMatch(/billed differently/);
  expect(paid.sent).toBe(false);

  // Cancelled while its session was still opening.
  const late = session([DONE]);
  const reviewer = new Reviewer();
  const open = async () => {
    void reviewer.close();
    return late.open();
  };
  expect(await reviewer.ask(RUN, open, "Look")).toMatch(/before anything was sent/);
  expect(reviewer.sent).toBe(false);
  expect([other.did, late.did]).toMatchObject([
    { sent: [], closed: 1 },
    { sent: [], closed: 1 },
  ]);
});
