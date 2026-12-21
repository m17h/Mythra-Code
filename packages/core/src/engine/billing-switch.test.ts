// A billing switch (decisions/0011, M3.32) reaches the sessions opened after it: the idle session
// that bills the old choice is never reused for the next turn, a running turn keeps the billing it
// started with, and each turn's usage counts against the billing it ran on (estimated costs and
// spending limits are API-key only). One scripted fake bills the sign-in, another the API key.
import type { ProviderInfo, Settings, Turn } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { Harness, until } from "./testing/harness.ts";

const TERMINAL = ["completed", "failed", "interrupted", "cancelled", "abandoned"];
const SIGN_IN = { billing: "subscription", authLabel: "Fake sign-in" } as const;
const API_KEY = { billing: "apiKey", authLabel: "Fake API key" } as const;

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

const codex = async () =>
  (await engine().snapshot<{ providers: ProviderInfo[] }>("providers")).providers.find(
    (p) => p.id === "codex",
  );

/** Settings › Providers: the choice is saved, then the provider is detected again. */
async function choose(billing: "subscription" | "apiKey"): Promise<void> {
  const { settings } = await engine().snapshot<{ settings: Settings }>("settings");
  const patch = { providers: { codex: { billing } } };
  await engine().ok("settings.update", { patch }, { expectRev: settings.rev });
  await until(async () => (await codex())?.auth.billing === billing);
}

async function send(threadId: string, text: string, binding?: object) {
  const rev = (await engine().thread(threadId)).thread.rev;
  const args = { threadId, input: { text }, ...(binding ? { binding } : {}) };
  return engine().ok<{ turnId?: string; queueEntryId?: string }>("turn.send", args, {
    expectRev: rev,
  });
}

const ended = (threadId: string, turnId: string): Promise<Turn> =>
  until(async () => {
    const t = (await engine().thread(threadId)).turns.find((x) => x.id === turnId);
    return t && TERMINAL.includes(t.status) ? t : null;
  });

const billed = async (turnId: string) =>
  (
    await engine().engine.store.all<{ billing: string }>(
      "SELECT billing FROM usage_records WHERE turn_id = ?",
      [turnId],
    )
  ).map((r) => r.billing);

describe("switching billing", () => {
  it("opens a session on the new billing for the next turn, and keeps it after a restart", async () => {
    h = await Harness.start(
      { session: SIGN_IN, turns: [turn().text("on the plan").usage(10, 4).end()] },
      { apiKey: { session: API_KEY, turns: [turn().text("on the key").usage(20, 6).end()] } },
    );
    const { threadId, turnId } = await h.newThread(await h.project(), "first");
    const first = await ended(threadId, turnId as string);
    expect(first).toMatchObject({ status: "completed", binding: { billing: "subscription" } });

    await choose("apiKey");
    const { turnId: next } = await send(threadId, "second");
    // The idle session bills the sign-in: reusing it refused this turn as a billing mismatch.
    const second = await ended(threadId, next as string);
    expect(second).toMatchObject({ status: "completed", binding: { billing: "apiKey" } });
    expect(h.counts.opens).toBe(2);
    expect(await billed(turnId as string)).toEqual(["subscription"]);
    expect(await billed(next as string)).toEqual(["apiKey"]);

    // A restart detects with the stored choice, so the next binding still bills the key.
    await h.crashAndRestart();
    expect(await codex()).toMatchObject({
      auth: { billing: "apiKey" },
      billingOptions: { selected: "apiKey" },
    });
  });

  it("lets a running turn finish on the billing it started with", async () => {
    h = await Harness.start(
      {
        session: SIGN_IN,
        turns: [turn().approval("ap-1", "Run the tests", "pnpm test").usage(10, 4).end()],
      },
      { apiKey: { session: API_KEY, turns: [turn().text("on the key").usage(20, 6).end()] } },
    );
    const { threadId, turnId } = await h.newThread(await h.project(), "run the tests");
    const req = await until(async () =>
      (await engine().thread(threadId)).requests.find((r) => r.state === "open"),
    );
    await choose("apiKey");
    // Sent with the model picked again: it waits in the queue and binds the thread to the key.
    const queued = await send(threadId, "then this", { model: "fake-model" });
    expect(queued.queueEntryId).toBeDefined();
    expect(h.counts.opens).toBe(1);

    const answer = { kind: "approval", optionId: "allow" };
    await h.ok("request.answer", { requestId: req.id, answer }, { expectRev: req.rev });
    const first = await ended(threadId, turnId as string);
    expect(first).toMatchObject({ status: "completed", binding: { billing: "subscription" } });
    // Counted against the sign-in it ran on, not the thread's new binding.
    expect(await billed(turnId as string)).toEqual(["subscription"]);

    const second = await until(async () =>
      (await engine().thread(threadId)).turns.find(
        (t) => t.id !== turnId && TERMINAL.includes(t.status),
      ),
    );
    expect(second).toMatchObject({ status: "completed", binding: { billing: "apiKey" } });
    expect(await billed(second.id)).toEqual(["apiKey"]);
    expect(h.counts.opens).toBe(2);
  });
});
