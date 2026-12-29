// More than one sign-in per provider (M3.38, decisions/0013). An extra account runs from its own
// folder and the user's own sign-in runs exactly as before; a thread resumes only on the account
// that made its session; nothing moves a thread to another account but the user, and never to one
// that isn't signed in or bills a key; removing an account deletes its folder and nothing it links
// to. The fake's extra accounts sign in by a file in their folder (testing/harness.ts).
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderInfo, Settings, Thread, Turn } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { FAKE_HOME_ENV } from "./testing/fake-accounts.ts";
import { BINDING, Harness, until } from "./testing/harness.ts";

const TERMINAL = ["completed", "failed", "interrupted", "cancelled", "abandoned"];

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

const settingsRev = async () =>
  (await engine().snapshot<{ settings: Settings }>("settings")).settings.rev;

/** An account command, at the settings' revision. */
async function onSettings<T = Record<string, string>>(
  method: "accounts.add" | "accounts.remove",
  args: object,
) {
  return engine().ok<T>(method, args, { expectRev: await settingsRev() });
}

/** Adds an account and, with `paid`, runs the fake sign-in (a file in its folder). */
async function addAccount(name: string, paid?: "subscription" | "apiKey") {
  const { accountId } = await onSettings<{ accountId: string }>("accounts.add", {
    provider: "codex",
    name,
  });
  const folder = join(engine().accountsRoot ?? "", "codex", accountId);
  if (paid) {
    writeFileSync(join(folder, "signed-in"), paid);
    await engine().signedIn("codex", accountId);
  }
  const status = paid ? "ready" : "signedOut";
  await until(
    async () => (await codex())?.accounts?.find((a) => a.id === accountId)?.status === status,
  );
  return { id: accountId, folder };
}

const ended = (threadId: string, turnId: string): Promise<Turn> =>
  until(async () => {
    const t = (await engine().thread(threadId)).turns.find((x) => x.id === turnId);
    return t && TERMINAL.includes(t.status) ? t : null;
  });

async function send(threadId: string, text: string) {
  const rev = (await engine().thread(threadId)).thread.rev;
  const r = await engine().ok<{ turnId: string }>(
    "turn.send",
    { threadId, input: { text } },
    { expectRev: rev },
  );
  return ended(threadId, r.turnId);
}

async function newThread(projectId: string, text: string, account?: string) {
  const r = await engine().ok<{ threadId: string; turnId: string }>("thread.create", {
    projectId,
    binding: account ? { ...BINDING, account } : BINDING,
    checkout: { kind: "projectFolder" },
    message: { text },
  });
  await ended(r.threadId, r.turnId);
  return r.threadId;
}

const thread = async (id: string): Promise<Thread> => (await engine().thread(id)).thread;

it("runs an extra account from its own folder and resumes a session only on its own account", async () => {
  h = await Harness.start({ turns: [turn().text("one").end()] }, { accounts: true });
  const main = (await codex())?.accounts;
  expect(main?.map((a) => [a.id, a.main, a.default])).toEqual([["main", true, true]]);
  const work = await addAccount("Work", "subscription");
  expect((await codex())?.accounts?.find((a) => a.id === work.id)).toMatchObject({
    name: "Work",
    main: false,
    auth: { billing: "subscription" },
  });

  const projectId = await engine().project();
  const onMain = await newThread(projectId, "hello");
  const onWork = await newThread(projectId, "hello", work.id);
  // The user's own sign-in runs without the folder variable; Work's session runs from its folder.
  expect(engine().counts.opened.map((o) => o.home)).toEqual([null, work.folder]);
  expect((await thread(onMain)).binding.account).toBeUndefined();
  expect((await thread(onWork)).binding.account).toBe(work.id);
  expect((await thread(onWork)).providerSession?.account).toBe(work.id);

  // A sign-in lands where that account's sessions look: main's is given no folder at all (U2).
  await engine().providers.signIns.prepare("codex", "main");
  await engine().providers.signIns.prepare("codex", work.id);
  expect(engine().signIn.envs.map((env) => env[FAKE_HOME_ENV])).toEqual([undefined, work.folder]);

  // A thread with a session doesn't change account by a binding change.
  const t = await thread(onMain);
  const moved = await engine().dispatch(
    "thread.update",
    { threadId: onMain, binding: { account: work.id } },
    { expectRev: t.rev },
  );
  expect(moved.ok ? null : moved.error.data).toMatchObject({
    code: "INVALID_STATE",
    details: { state: "hasSession" },
  });

  // After a restart each session resumes on the account that made it, and only there.
  await engine().crashAndRestart();
  const before = engine().counts.opened.length;
  await send(onMain, "again");
  await send(onWork, "again");
  const after = engine().counts.opened.slice(before);
  expect(after.map((o) => [o.resume, o.home])).toEqual([
    [(await thread(onMain)).providerSession?.sessionId, null],
    [(await thread(onWork)).providerSession?.sessionId, work.folder],
  ]);
});

it("moves a thread stopped at a usage limit only when the user asks, carrying a briefing", async () => {
  const limit = {
    kind: "usageLimit" as const,
    message: "You've hit your usage limit.",
    retryAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  h = await Harness.start(
    { turns: [turn().text("working").end("failed", limit)] },
    { accounts: { turns: [turn().text("picked up").end()] } },
  );
  const work = await addAccount("Work", "subscription");
  const out = await addAccount("Signed out");
  const keyed = await addAccount("Keyed", "apiKey");
  const projectId = await engine().project();
  const r = await engine().ok<{ threadId: string; turnId: string }>("thread.create", {
    projectId,
    binding: BINDING,
    checkout: { kind: "projectFolder" },
    message: { text: "build it" },
  });
  const stopped = await ended(r.threadId, r.turnId);
  expect(stopped.error?.kind).toBe("usageLimit");

  // Nothing moved by itself: the thread is where it was, with no other turn and no switch.
  const snap = await engine().thread(r.threadId);
  expect(snap.thread.binding.account).toBeUndefined();
  expect(snap.turns).toHaveLength(1);
  expect(JSON.stringify(snap)).not.toContain("accountSwitch");

  // Never to an account that isn't signed in, or that a key pays for.
  for (const target of [out.id, keyed.id]) {
    const refused = await engine().dispatch(
      "thread.continueOnAccount",
      { threadId: r.threadId, accountId: target, continue: true },
      { expectRev: (await thread(r.threadId)).rev },
    );
    expect(refused.ok ? null : refused.error.data).toMatchObject({ code: "INVALID_STATE" });
  }
  expect((await thread(r.threadId)).binding.account).toBeUndefined();

  // The user's click: the thread moves to Work and a turn picks up where it stopped.
  const opens = engine().counts.opened.length;
  const moved = await engine().ok<{ turnId: string | null }>(
    "thread.continueOnAccount",
    { threadId: r.threadId, accountId: work.id, continue: true },
    { expectRev: (await thread(r.threadId)).rev },
  );
  expect(moved.turnId).not.toBeNull();
  const next = await ended(r.threadId, moved.turnId ?? "");
  expect(next.status).toBe("completed");
  expect(next.binding.account).toBe(work.id);
  const t = await thread(r.threadId);
  expect(t.binding.account).toBe(work.id);
  expect(t.providerSession?.account).toBe(work.id);
  expect(t.carry).toBeUndefined();
  // Codex can't carry a session between sign-ins: a new session on Work, told the story so far.
  const open = engine().counts.opened[opens];
  expect(open).toMatchObject({ resume: null, home: work.folder });
  expect(open?.instructions.join("\n")).toContain("usage limit");
  // That briefing is part of the session's instructions: a resume after a restart has it too.
  await engine().crashAndRestart();
  await send(r.threadId, "again");
  expect(engine().counts.opened.at(-1)).toEqual({ ...open, resume: t.providerSession?.sessionId });
  const items = (await engine().thread(r.threadId)).items;
  expect(JSON.stringify(items)).toContain("accountSwitch");
});

it("removes an extra account's folder and nothing it links to, and never the user's own", async () => {
  h = await Harness.start({ turns: [] }, { accounts: true });
  const shared = join(engine().mainHome, "skills");
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "SKILL.md"), "keep me\n");
  writeFileSync(join(engine().mainHome, "auth.json"), "main's sign-in\n");
  const work = await addAccount("Work", "subscription");
  // What a shared folder looks like inside an account (a junction on Windows).
  symlinkSync(shared, join(work.folder, "skills"), "junction");

  const main = await engine().dispatch(
    "accounts.remove",
    { provider: "codex", accountId: "main" },
    { expectRev: await settingsRev() },
  );
  expect(main.ok).toBe(false);

  await onSettings("accounts.remove", { provider: "codex", accountId: work.id });
  await until(() => !existsSync(work.folder));
  expect(readFileSync(join(shared, "SKILL.md"), "utf8")).toBe("keep me\n");
  expect(readFileSync(join(engine().mainHome, "auth.json"), "utf8")).toBe("main's sign-in\n");
  await until(async () => (await codex())?.accounts?.length === 1);
});
