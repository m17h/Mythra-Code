// What a restart leaves held (lifecycle.md §10.4), and what the user's choice makes of it. Dropping
// the message ("Don't send", or archiving) used to keep the hold, so the thread never sent anything
// again (found with the user guide, M7.7).
import type { CommandName, HandoffPreview, TurnStatus } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { Harness, principal, until } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  const errors = h?.errors ?? [];
  await h?.close();
  h = null;
  if (errors.length) console.log("ENGINE ERRORS", errors);
});

function engine(): Harness {
  if (!h) throw new Error("no engine");
  return h;
}

const became = (threadId: string, turnId: string, ...status: TurnStatus[]) =>
  until(async () => status.includes((await engine().turn(threadId, turnId)).status));

/** A command at the thread's revision, as a button on it sends one. */
async function press(threadId: string, method: CommandName, args: object) {
  const expectRev = (await engine().thread(threadId)).thread.rev;
  return engine().ok(method, args, method === "turn.stop" ? {} : { expectRev });
}

/** A message that waits for another thread's turn in the same folder when the engine dies. */
async function waiting() {
  const projectId = await engine().project();
  const first = await engine().newThread(projectId, "a long job");
  await became(first.threadId, first.turnId as string, "running");
  const { threadId, turnId } = await engine().newThread(projectId, "deploy it");
  await until(async () => (await engine().turn(threadId, turnId as string)).waitingFor === "lease");
  await engine().crashAndRestart();
  expect((await engine().thread(threadId)).thread.hold).toMatchObject({ reason: "engineRestart" });
  return { threadId, turnId: turnId as string };
}

/** A message its provider hasn't confirmed when the engine dies. */
async function sending() {
  const { threadId, turnId } = await engine().newThread(await engine().project(), "deploy it");
  await until(async () => {
    const t = await engine().turn(threadId, turnId as string);
    return t.delivery === "inFlight";
  });
  await engine().crashAndRestart();
  await became(threadId, turnId as string, "unresolved");
  return { threadId, turnId: turnId as string };
}

type Caught = Awaited<ReturnType<typeof waiting>>;
const LONG = turn().text("on it").sleep(60_000).end();
const UNCONFIRMED = turn("manual").sleep(60_000).end();

it.each<[string, () => Promise<Caught>, (c: Caught) => Promise<unknown>]>([
  [
    "a message that was waiting, not sent",
    waiting,
    ({ threadId }) => press(threadId, "turn.stop", { threadId }),
  ],
  [
    "a message that was waiting, its thread archived and brought back",
    waiting,
    async ({ threadId }) => {
      await press(threadId, "thread.archive", { threadId, archived: true });
      await press(threadId, "thread.archive", { threadId, archived: false });
    },
  ],
  [
    "a message nobody confirmed, which did arrive",
    sending,
    ({ threadId, turnId }) =>
      press(threadId, "turn.resolve", { turnId, decision: "markDelivered" }),
  ],
])("%s: nothing goes out, and the thread is free again", async (_, caught, choose) => {
  h = await Harness.start(
    { turns: [caught === waiting ? LONG : UNCONFIRMED], resumeTurns: [LONG] },
    { git: true },
  );
  const at = await caught();
  const { threadId } = at;
  await choose(at);
  await h.engine.settle();
  expect((await h.thread(threadId)).thread).toMatchObject({ hold: null, activity: "idle" });
  expect((await h.desk()).filter((e) => e.threadId === threadId)).toEqual([]);
  expect(h.counts.sends).toBe(1);

  // Keep, Land and Hand off all refuse a thread with a live turn; there is none now.
  const target = { provider: "codex", model: "fake-model-2", permissionMode: "ask" };
  const preview = await h.engine.dispatch(principal(), {
    method: "handoff.preview",
    params: { sourceThreadId: threadId, target },
  });
  expect(preview.ok && (preview.result as HandoffPreview)).toMatchObject({
    sourceBusy: false,
    sameCheckoutAllowed: true,
  });
  // The next message goes out at once, Stop stops it, and the thread can be put away.
  const next = await press(threadId, "turn.send", { threadId, input: { text: "never mind" } });
  await became(threadId, next.turnId as string, "running");
  await press(threadId, "turn.stop", { threadId });
  await became(threadId, next.turnId as string, "interrupted");
  await press(threadId, "thread.archive", { threadId, archived: true });
});
