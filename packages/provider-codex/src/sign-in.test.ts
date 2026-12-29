// Signing in to Codex from Mythra (U2). `codex login` deletes the sign-in there is before the new one
// is done, so cancelling it signed the user out; the app-server's own keeps it. A finished one reaches
// new threads only if no process that read the old sign-in serves them, and a turn that's running on
// one isn't stopped for it. A sign-in that ends mid-turn has to be told from any other failure.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TurnReader } from "@mythra/provider-kit";
import { afterAll, expect, it } from "vitest";
import { turnFailure } from "./items.ts";
import {
  FakeCodex,
  type FakeServerScript,
  FIXTURES_DIR,
  fakeOpenOptions,
  started,
} from "./testing/fake-script.ts";

const FIXTURE = JSON.parse(readFileSync(join(FIXTURES_DIR, "sign-in.json"), "utf8"));
const fake = new FakeCodex();
afterAll(() => fake.cleanup());

async function login(name: string, script: Partial<FakeServerScript>) {
  const logPath = fake.path(`${name}.log`);
  const a = fake.adapter({ turns: [], ...script, logPath });
  const o = fakeOpenOptions();
  const ctx = { ...o, platform: process.platform, homeDir: fake.dir };
  const signIn = await a.signIn?.prepare(ctx);
  if (signIn?.kind !== "browser") throw new Error("expected a browser sign-in");
  const sent = () =>
    existsSync(logPath)
      ? readFileSync(logPath, "utf8")
          .split("\n")
          .filter((l) => l.startsWith("account/log"))
      : [];
  return { signIn, sent };
}

// quirk: CODEX-084
it("signs in with ChatGPT on Codex's own page, and cancels only what it started", async () => {
  const { loginId, authUrl } = FIXTURE.started;
  const urls: string[] = [];
  const run = (signIn: Awaited<ReturnType<typeof login>>["signIn"], abort: AbortController) =>
    signIn.run({
      signal: abort.signal,
      onUrl: (url) => {
        urls.push(url);
        if (urls.length === 3) abort.abort();
      },
    });

  const good = await login("good", { login: FIXTURE });
  expect(await run(good.signIn, new AbortController())).toEqual({ ok: true });
  expect(good.sent()).toEqual([`account/login/start {"type":"chatgpt"}`]);

  const { started: page, refused } = FIXTURE;
  const bad = await login("bad", { login: { started: page, completed: refused } });
  expect(await run(bad.signIn, new AbortController())).toEqual({
    ok: false,
    problem: "Login was not completed",
  });

  const left = await login("left", { login: { started: page } });
  expect(await run(left.signIn, new AbortController())).toMatchObject({ ok: false });
  expect(left.sent()).toEqual([
    `account/login/start {"type":"chatgpt"}`,
    `account/login/cancel {"loginId":"${loginId}"}`,
  ]);
  expect(urls).toEqual([authUrl, authUrl, authUrl]);
});

// quirk: CODEX-084
it("keeps nothing on the old sign-in but the turn that runs on it", async () => {
  const steps = [{ reply: true as const }, started("u1"), { awaitInterrupt: true as const }];
  const a = fake.adapter(
    { turns: [{ id: "u1", steps }] },
    { supervisorOptions: { idleMs: 60_000, closeGraceMs: 300 } },
  );
  const o = fakeOpenOptions({ env: { ...fakeOpenOptions().env, CODEX_HOME: fake.path("home") } });
  const ctx = { ...o, platform: process.platform, homeDir: fake.dir };
  const key = await a.profileKey(o.env, o.launcher);
  const s = await a.open(o);
  const old = a.supervisor.runtimes(key)[0];
  const turn = new TurnReader(s.send({ text: "work" }));
  await turn.waitFor("turn.started", 5_000);

  await a.signIn?.renewed?.(ctx);
  expect(old?.alive).toBe(true);
  const next = await a.open(o);
  expect(a.supervisor.runtimes(key)[0]).not.toBe(old);
  await s.interrupt();
  await turn.finish(5_000);
  await s.close();
  await old?.exited;

  // One nobody uses stops at once.
  const idle = a.supervisor.runtimes(key)[0];
  await next.close();
  expect(idle?.alive).toBe(true);
  await a.signIn?.renewed?.(ctx);
  await idle?.exited;
});

// quirk: CODEX-085
it("knows a refused sign-in from any other failure", () => {
  const kinds = (errors: unknown[]) => errors.map((e) => turnFailure(e, "Failed.").kind);
  expect(kinds(FIXTURE.signedOutErrors)).toEqual(["auth", "auth", "auth", "auth"]);
  expect(kinds(FIXTURE.otherErrors)).not.toContain("auth");
});
