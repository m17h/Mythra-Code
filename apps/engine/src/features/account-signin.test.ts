// Signing in to a provider from Mythra (U2). An account that was ready all along was reported signed in
// the moment its login opened; "Signed in" has to mean this login finished and a fresh detection agrees,
// and one that's cancelled or fails has to leave the sign-in there was. Afterwards idle sessions move
// to the new sign-in, and a turn that's running isn't stopped for it. The login is a fake.
import { FakeSignIn } from "@mythra/core/testing";
import type { ProviderInfo, SignInRun, ThreadSnapshot } from "@mythra/protocol";
import { type DetectResult, turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

let h: FeatureHarness;
afterEach(() => h.close());

const as = (email: string): DetectResult => ({
  status: "ready",
  auth: { billing: "subscription", label: "Fake plan", fingerprint: `fake:${email}` },
  email,
});

/** A Claude whose detection says what the test sets, and whose login the test ends. No browser opens. */
async function start(claude: HarnessOptions["claude"] = {}) {
  const login = new FakeSignIn();
  const world = { login, found: as("sam@example.com"), pages: 0 };
  h = await FeatureHarness.start({
    claude,
    claudeAdapter: { signIn: login, detect: async () => world.found },
    launcher: async () => {
      world.pages++;
    },
  });
  return world;
}

async function claude(): Promise<ProviderInfo> {
  const { snapshot } = await h.engine.snapshot("providers", {});
  const all = (snapshot as { providers: ProviderInfo[] }).providers;
  return all.find((p) => p.id === "claude") as ProviderInfo;
}

const args = { provider: "claude", accountId: "main", cols: 80, rows: 16 };
const signIn = () => h.ok<{ signInId: string }>("accounts.signIn", args);
const reached = (id: string, state: SignInRun["state"]) =>
  until(async () => (await claude()).signIns?.find((r) => r.id === id && r.state === state));

it("says signed in only once this login finished and Claude agrees", async () => {
  const world = await start();
  expect((await claude()).capabilities.signIn).toBe(true);

  // Ready before, and still waiting for the browser: nothing was signed in yet.
  const first = await signIn();
  await reached(first.signInId, "browser");
  await h.engine.providersChanged();
  expect(await claude()).toMatchObject({ status: "ready", signIns: [{ state: "browser" }] });

  world.login.finish("It was refused.");
  const refused = await reached(first.signInId, "failed");
  expect(refused.problem).toBe("It was refused.");
  expect(await claude()).toMatchObject({ status: "ready", auth: as("sam@example.com").auth });

  // Cancelled: it's gone, and the sign-in is the one there was.
  const second = await signIn();
  await reached(second.signInId, "browser");
  await h.ok("accounts.cancelSignIn", second);
  await until(async () => !(await claude()).signIns);
  expect(await claude()).toMatchObject({ status: "ready", auth: as("sam@example.com").auth });

  // The login says it went through and Claude doesn't: that isn't signed in.
  const third = await signIn();
  await reached(third.signInId, "browser");
  world.found = { status: "signedOut" };
  world.login.finish();
  expect((await reached(third.signInId, "failed")).problem).toMatch(/still says it's signed out/);

  const fourth = await signIn();
  await reached(fourth.signInId, "browser");
  world.found = as("work@example.com");
  world.login.finish();
  expect((await reached(fourth.signInId, "done")).who).toBe("work@example.com");
  expect((await claude()).status).toBe("ready");
  expect(world.pages).toBe(4);
});

it("moves idle sessions to the new sign-in, and lets a running turn finish", async () => {
  const asks = turn().text("one").approval("r1", "Run it?").text("two").end();
  const world = await start({ turns: [asks], resumeTurns: [turn().text("three").end()] });
  const projectId = await h.project();
  const snap = async (threadId: string) =>
    (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
  const open = (id: string) =>
    until(async () => (await snap(id)).requests.find((r) => r.state === "open"));
  const allow = async (id: string) => {
    const r = await open(id);
    const answer = { kind: "approval", optionId: "allow" };
    await h.ok("request.answer", { requestId: r.id, answer }, { expectRev: r.rev });
    await until(async () => (await snap(id)).turns.at(-1)?.status === "completed");
  };
  const idle = await h.thread(projectId, "claude", "hello");
  await allow(idle.threadId);
  const busy = await h.thread(projectId, "claude", "hello");
  await open(busy.threadId);
  const before = h.opened.length;

  const { signInId } = await signIn();
  await reached(signInId, "browser");
  world.found = as("work@example.com");
  world.login.finish();
  await reached(signInId, "done");
  expect(world.login.letGo).toBeGreaterThan(0);
  expect((await snap(busy.threadId)).turns.at(-1)?.status).toBe("running");
  await allow(busy.threadId);

  for (const { threadId } of [idle, busy]) {
    const { thread } = await snap(threadId);
    await h.ok("turn.send", { threadId, input: { text: "again" } }, { expectRev: thread.rev });
    await until(async () => {
      const { turns } = await snap(threadId);
      return turns.length === 2 && turns[1]?.status === "completed";
    });
  }
  // Each went to a process of its own, not to one from before.
  expect(h.opened.slice(before).map((o) => o.resumeId !== null)).toEqual([true, true]);
});

it("looks at Claude again when a turn finds its sign-in refused, and signs nothing in", async () => {
  const refused = turn().end("failed", { kind: "auth", message: "Please run /login" });
  const world = await start({ turns: [refused] });
  const projectId = await h.project();
  world.found = { status: "signedOut" };
  expect((await claude()).status).toBe("ready");
  await h.thread(projectId, "claude", "hello");
  await until(async () => (await claude()).status === "signedOut");
  expect(world.login.envs).toEqual([]);
});
