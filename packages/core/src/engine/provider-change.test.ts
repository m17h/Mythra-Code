// A thread whose model changes to another provider's (product.md §2.12). No provider can resume
// another's session, but the engine used to offer it anyway, and when the new provider had no such
// conversation it opened an empty one without a word: the thread went on as if the agent knew it.
// Now a session goes only to the provider and account that made it, and an agent that starts without
// the conversation so far says so in the thread, once.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BindingInput, ProviderInfo, Settings, Thread } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { BINDING, Harness, until } from "./testing/harness.ts";

const CLAUDE = { provider: "claude", model: "fake-opus", permissionMode: "ask" } as const;
const TURNS = [turn().text("one").end(), turn().text("two").end()];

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

const thread = async (id: string): Promise<Thread> => (await engine().thread(id)).thread;
const OVER = ["completed", "failed", "interrupted", "cancelled", "abandoned"];
const ended = async (threadId: string, turnId: string) => {
  const t = await until(async () => {
    const { turns } = await engine().thread(threadId);
    return turns.find((x) => x.id === turnId && OVER.includes(x.status));
  });
  expect(t.error?.message ?? t.status).toBe("completed");
};

async function start(binding: BindingInput) {
  const projectId = await engine().project();
  const r = await engine().ok<{ threadId: string; turnId: string }>("thread.create", {
    ...{ projectId, binding, checkout: { kind: "projectFolder" }, message: { text: "hello" } },
  });
  await ended(r.threadId, r.turnId);
  return r.threadId;
}

async function change(threadId: string, binding: Partial<BindingInput>) {
  const { rev } = await thread(threadId);
  await engine().ok("thread.update", { threadId, binding }, { expectRev: rev });
}

async function send(threadId: string, text: string) {
  const { rev } = await thread(threadId);
  const args = { threadId, input: { text } };
  const r = await engine().ok<{ turnId: string }>("turn.send", args, { expectRev: rev });
  await ended(threadId, r.turnId);
}

/** What the thread shows: each message, and each word that an agent started without the rest. */
const shown = async (threadId: string) =>
  (await engine().thread(threadId)).items.flatMap((i) => {
    if (i.type === "user") return [i.text];
    return i.type === "notice" && i.notice === "freshStart" ? [i.text] : [];
  });

it("starts fresh on another provider, never on the old one's session, and says so once", async () => {
  // This provider keeps nothing, so it can't reopen its own conversation either.
  h = await Harness.start(
    { session: { resumable: false }, turns: TURNS },
    { claude: { turns: TURNS } },
  );
  const id = await start(CLAUDE);
  await change(id, BINDING);
  await send(id, "go on");
  await send(id, "and on");
  expect(engine().counts.opened.map((o) => o.resume)).toEqual([null]);
  const otherProvider = expect.stringMatching(/started fresh with this message.*which was with/);
  expect(await shown(id)).toEqual(["hello", "go on", otherProvider, "and on"]);
  expect((await thread(id)).providerSession?.provider).toBe("codex");

  // The same provider on another model is asked for its own session. It lost it, and that's said too.
  await change(id, { model: "fake-model-2" });
  await send(id, "still there?");
  const lost = expect.stringContaining("couldn't reopen this conversation");
  expect((await shown(id)).slice(-2)).toEqual(["still there?", lost]);
  expect(engine().counts.opened.map((o) => o.resume !== null)).toEqual([false, true, false]);
});

it("goes back to the conversation, on its account, when nothing was sent on the other provider", async () => {
  h = await Harness.start({ turns: TURNS }, { claude: { turns: TURNS }, accounts: true });
  const { rev } = (await engine().snapshot<{ settings: Settings }>("settings")).settings;
  const { accountId } = await engine().ok<{ accountId: string }>(
    "accounts.add",
    { provider: "codex", name: "Work" },
    { expectRev: rev },
  );
  writeFileSync(join(engine().accountsRoot ?? "", "codex", accountId, "signed-in"), "subscription");
  await engine().signedIn("codex", accountId);
  await until(async () => {
    const { providers } = await engine().snapshot<{ providers: ProviderInfo[] }>("providers");
    const codex = providers.find((p) => p.id === "codex");
    return codex?.accounts?.find((a) => a.id === accountId)?.status === "ready";
  });

  const id = await start({ ...BINDING, account: accountId });
  await change(id, CLAUDE);
  await change(id, BINDING);
  expect((await thread(id)).binding.account).toBe(accountId);
  await send(id, "go on");
  // The session it had is still open and goes on: no other one was opened.
  expect(engine().counts.opened).toHaveLength(1);
  expect(await shown(id)).toEqual(["hello", "go on"]);

  // A conversation with another provider ties the thread to none of this one's accounts.
  const other = await start(CLAUDE);
  await change(other, BINDING);
  await change(other, { account: accountId });
  await send(other, "go on");
  expect(engine().counts.opened.at(-1)?.resume).toBeNull();
  const now = { provider: "codex", account: accountId };
  expect((await thread(other)).providerSession).toMatchObject(now);
});
