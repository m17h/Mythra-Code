// What a provider that is slow, broken or gone does to a turn (lifecycle.md T9b, T21, T25–T31). Each
// of these left a thread stuck, or let an agent work on in a folder nobody watched any more.
import type { NormalizedEvent, ProviderSession, TokenUsage } from "@mythra/provider-kit";
import { createFakeAdapter, createProcessLauncher, hold, turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { TIMERS } from "../lifecycle/types.ts";
import type { OpenedSession, OpenSessionRequest } from "./ports.ts";
import { createAdapterProviderPort } from "./providers.ts";
import { realClock } from "./support.ts";
import { Harness, until } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

function engine(): Harness {
  if (!h) throw new Error("no engine");
  return h;
}

/** The start and stop limits pass at once; every other timer keeps its time. */
const HURRIED = {
  now: realClock.now,
  setTimer: (ms: number, fn: () => void) =>
    realClock.setTimer(ms === TIMERS.T_startAck || ms === TIMERS.T_stopGrace ? 30 : ms, fn),
};

const became = (threadId: string, turnId: string, status: string) =>
  until(async () => (await engine().turn(threadId, turnId)).status === status);

async function send(threadId: string, text: string): Promise<string> {
  const expectRev = (await engine().thread(threadId)).thread.rev;
  const r = await engine().ok("turn.send", { threadId, input: { text } }, { expectRev });
  return r.turnId as string;
}

/** The first session opened gets `change`d; later ones are the fake provider's own. */
function firstSession(change: (o: OpenedSession) => void): void {
  const { providers } = engine();
  const open = providers.open.bind(providers);
  let first = true;
  providers.open = async (req: OpenSessionRequest) => {
    const opened = await open(req);
    if (first) change(opened);
    first = false;
    return opened;
  };
}

/** A message its provider took nothing of before the start limit passed. */
async function unconfirmed() {
  const start = hold();
  const slow = turn("manual").step(start.step).startReply().text("here now").end();
  h = await Harness.start(
    { turns: [slow], resumeTurns: [turn().text("two").end()] },
    { clock: HURRIED },
  );
  const { threadId, turnId } = await h.newThread(await h.project(), "hello");
  await became(threadId, turnId as string, "unresolved");
  expect((await h.thread(threadId)).thread.hold).toMatchObject({ reason: "deliveryUnknown" });
  return { threadId, turnId: turnId as string, start };
}

it("a provider that starts late clears the question whether the message arrived", async () => {
  const { threadId, turnId, start } = await unconfirmed();
  start.release();
  await became(threadId, turnId, "completed");
  expect(await engine().turn(threadId, turnId)).toMatchObject({ delivery: "accepted" });
  const { thread, items } = await engine().thread(threadId);
  expect(thread).toMatchObject({ hold: null, activity: "idle" });
  expect(items).toContainEqual(expect.objectContaining({ type: "assistant", text: "here now" }));
});

it("discarding an unconfirmed message ends the session that may still start it", async () => {
  const { threadId, turnId, start } = await unconfirmed();
  const expectRev = (await engine().thread(threadId)).thread.rev;
  await engine().ok("turn.resolve", { turnId, decision: "discard" }, { expectRev });
  await became(threadId, await send(threadId, "something else"), "completed");
  expect(engine().counts.opens).toBe(2);
  start.release();
});

it("a session that ended with its turn isn't used for the next message", async () => {
  h = await Harness.start({ turns: [], resumeTurns: [turn().text("two").end()] });
  firstSession(({ session }) => {
    session.send = async function* (): AsyncGenerator<NormalizedEvent> {
      yield { type: "turn.started" };
      yield { type: "turn.ended", status: "interrupted", cause: "sessionClosed" };
    };
  });
  const { threadId, turnId } = await h.newThread(await h.project(), "hello");
  await became(threadId, turnId as string, "interrupted");
  await became(threadId, await send(threadId, "again"), "completed");
  expect(h.counts.opens).toBe(2);
});

it("words that arrive after a forced stop don't stay streaming", async () => {
  h = await Harness.start({ turns: [] }, { clock: HURRIED });
  let closed = () => {};
  const gone = new Promise<void>((r) => {
    closed = r;
  });
  let over = false;
  firstSession(({ session }) => {
    const close = session.close.bind(session);
    session.close = () => {
      closed();
      return close();
    };
    session.interrupt = () => Promise.resolve();
    session.send = async function* (): AsyncGenerator<NormalizedEvent> {
      yield { type: "turn.started" };
      await gone;
      yield { type: "text.delta", channel: "assistant", itemId: "late", delta: "too late" };
      over = true;
    } as ProviderSession["send"];
  });
  const { threadId, turnId } = await h.newThread(await h.project(), "hello");
  await became(threadId, turnId as string, "running");
  await h.ok("turn.stop", { threadId });
  await became(threadId, turnId as string, "interrupted");
  await until(() => over);
  await h.engine.settle();
  const { items } = await h.thread(threadId);
  expect(items.filter((i) => "streaming" in i && i.streaming)).toEqual([]);
});

it("a start that fails in Mythra itself ends the turn instead of leaving it starting", async () => {
  h = await Harness.start({ turns: [] });
  firstSession(({ session }) => {
    Object.defineProperty(session, "init", { value: { ...session.init, auth: undefined } });
  });
  const { threadId, turnId } = await h.newThread(await h.project(), "hello");
  await became(threadId, turnId as string, "failed");
  expect(await h.turn(threadId, turnId as string)).toMatchObject({ delivery: "notSent" });
});

it("refuses an answer the request didn't offer, and leaves it open for a real one", async () => {
  h = await Harness.start({ turns: [turn().approval("ap-1", "Run it").text("ran").end()] });
  const { threadId, turnId } = await h.newThread(await h.project(), "run it");
  const req = await until(async () =>
    (await engine().thread(threadId)).requests.find((r) => r.state === "open"),
  );
  const answer = (a: object) =>
    engine().dispatch("request.answer", { requestId: req.id, answer: a }, { expectRev: req.rev });
  for (const wrong of [
    { kind: "approval", optionId: "always" },
    { kind: "question", answers: [] },
  ]) {
    const r = await answer(wrong);
    expect(!r.ok && r.error.data.code).toBe("INVALID_PARAMS");
  }
  expect((await answer({ kind: "approval", optionId: "allow" })).ok).toBe(true);
  await became(threadId, turnId as string, "completed");
});

// quirk: CODEX-078
it("bills a resumed session only for what it used since", async () => {
  const used = (input: number, output: number) =>
    turn().step({ op: "usage", input, output, scope: "cumulative" }).end();
  h = await Harness.start({
    session: { usedBefore: { input: 120, output: 12 } },
    turns: [used(120, 12)],
    resumeTurns: [used(150, 15)],
  });
  const { threadId, turnId } = await h.newThread(await h.project(), "one");
  await became(threadId, turnId as string, "completed");
  await h.crashAndRestart();
  await became(threadId, await send(threadId, "two"), "completed");
  const rows = await h.engine.store.all(
    "SELECT input_tokens AS i, output_tokens AS o FROM usage_records ORDER BY at",
  );
  expect(rows).toEqual([
    { i: 120, o: 12 },
    { i: 30, o: 3 },
  ]);
});

// quirk: CODEX-079
it("counts a running total that began again in full", async () => {
  const totals: TokenUsage[] = [];
  const total = (input: number, cached: number, output: number, reasoning: number) =>
    totals.push({
      inputTokens: input,
      cachedInputTokens: cached,
      outputTokens: output,
      reasoningTokens: reasoning,
      costUsdHint: null,
      scope: "cumulative",
    });
  total(100, 900, 50, 20);
  total(130, 1900, 80, 25);
  total(40, 0, 10, 5); // it began again
  total(60, 40, 30, 5);
  h = await Harness.start({ turns: [] });
  firstSession(({ session }) => {
    session.send = async function* (): AsyncGenerator<NormalizedEvent> {
      yield { type: "turn.started" };
      for (const usage of totals.splice(0, 2)) yield { type: "usage", usage };
      yield { type: "turn.ended", status: "completed" };
    };
  });
  const { threadId, turnId } = await h.newThread(await h.project(), "one");
  await became(threadId, turnId as string, "completed");
  await became(threadId, await send(threadId, "two"), "completed");
  const rows = await h.engine.store.all(
    `SELECT input_tokens AS i, cached_input_tokens AS c, output_tokens AS o, reasoning_tokens AS r
       FROM usage_records ORDER BY rowid`,
  );
  expect(rows).toEqual([
    { i: 100, c: 900, o: 50, r: 20 },
    { i: 30, c: 1000, o: 30, r: 5 },
    { i: 40, c: 0, o: 10, r: 5 },
    { i: 20, c: 40, o: 20, r: 0 },
  ]);
});

it("ends an archived thread's idle session", async () => {
  h = await Harness.start({ turns: [turn().text("one").end()] });
  let closes = 0;
  firstSession(({ session }) => {
    const close = session.close.bind(session);
    session.close = () => {
      closes++;
      return close();
    };
  });
  const { threadId, turnId } = await h.newThread(await h.project(), "hello");
  await became(threadId, turnId as string, "completed");
  await h.engine.settle();
  const expectRev = (await h.thread(threadId)).thread.rev;
  await h.ok("thread.archive", { threadId, archived: true }, { expectRev });
  await until(() => closes === 1);
});

it("one provider that can't be read doesn't hide the others", async () => {
  const fake = createFakeAdapter({ script: { turns: [] } });
  const broken = { ...fake, models: () => Promise.reject(new Error("no catalog")) };
  const port = createAdapterProviderPort({
    adapters: { claude: broken, codex: fake },
    launcher: createProcessLauncher(),
    env: {},
  });
  await port.refresh();
  expect(port.info("claude")).toMatchObject({ status: "error", error: "no catalog" });
  expect(port.info("codex")).toMatchObject({ status: "ready" });
});
