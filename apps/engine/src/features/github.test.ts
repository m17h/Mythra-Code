// Mythra's sign-in to GitHub (decisions/0017), against a stand-in GitHub on this computer (its real
// Git over HTTP included), an in-memory keychain and a home folder of the test's own: the sign-in in the
// browser, a new project's repository and first push, the identity for its commits, renewing the
// token, and that no secret gets into what the engine answers, stores or logs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitHubStatus, ProjectGitHub } from "@mythra/protocol";
import { memoryBackend, type SecretBackend } from "@mythra/voice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FAKE_ACCOUNT, type FakeGitHub, fakeGitHub } from "../dev/fake-github.ts";
import { decodeSignIn, encodeSignIn, identityOf, type SignIn } from "../github/account.ts";
import { readOAuthApp } from "../github/oauth-app.ts";
import type { GitHubDeps } from "./github.ts";
import { FeatureHarness, until } from "./test-harness.ts";

let home: string;
let hub: FakeGitHub;
let h: FeatureHarness;
let keychain: SecretBackend;
/** The pages Mythra opened in the browser. */
let opened: string[];

const setIdentity = (config: string) => writeFileSync(join(home, ".gitconfig"), config);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mythra-github-"));
  // Never the user's own Git config: not its name, and not its credential helpers.
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, "xdg"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  setIdentity("");
  hub = await fakeGitHub(home);
  keychain = memoryBackend();
  opened = [];
});
afterEach(async () => {
  await h?.close();
  await hub.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const start = async (o: Partial<GitHubDeps> = {}) => {
  h = await FeatureHarness.start({
    github: {
      backend: keychain,
      app: hub.app,
      site: hub.site,
      open: async (url) => void opened.push(url),
      ...o,
    },
  });
};

const status = async () =>
  ((await h.engine.snapshot("github")).snapshot as { status: GitHubStatus }).status;
const settled = (state: GitHubStatus["state"]) =>
  until(async () => {
    const s = await status();
    return s.state === state ? s : null;
  });
/** Presses Sign in, and gives the page that opened. */
const press = async () => {
  const before = opened.length;
  await h.ok("github.signIn", {});
  return until(() => opened[before] ?? null);
};
const signIn = async () => {
  const shown = await hub.browse(await press());
  await settled("signedIn");
  return shown;
};
const kept = async () => decodeSignIn(await keychain.read());
const create = (name: string) =>
  h.ok<{ path: string; github: ProjectGitHub }>("project.create", {
    parent: h.root,
    name,
    github: { name },
  });
const asked = (what: string) => hub.requests.filter((r) => r === what).length;

/** One request to the listener, with any Host: its status, or null when nothing listens. */
const visit = (url: string, host?: string) =>
  new Promise<number | null>((done) => {
    get(url, { agent: false, headers: host ? { host } : {} }, (res) => {
      res.resume();
      done(res.statusCode ?? 0);
    }).on("error", () => done(null));
  });

// quirk: GIT-037
it("signs in through the browser, takes one callback, and signs out", async () => {
  await start();
  const page = await press();
  expect((await status()).state).toBe("waiting");
  const back = await hub.authorize(page);
  expect(back).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback\?/);

  // Not this sign-in's: another state, another path, a name that points at this computer.
  const forged = new URL(back);
  forged.searchParams.set("state", "x".repeat(43));
  expect(await visit(forged.href)).toBe(400);
  expect(await visit(back.replace("/callback", "/"))).toBe(400);
  expect(await visit(back, "evil.example")).toBe(400);
  expect((await status()).state).toBe("waiting");
  expect(asked("POST /login/oauth/access_token")).toBe(0);

  const shown = await (await fetch(back)).text();
  expect(shown).toContain("You're signed in to Mythra Code");
  expect(await settled("signedIn")).toMatchObject({
    account: { login: FAKE_ACCOUNT.login, name: FAKE_ACCOUNT.name },
    problem: null,
  });
  expect(await visit(back)).toBeNull();
  expect(asked("POST /login/oauth/access_token")).toBe(1);

  // Still signed in after a restart, from the keychain.
  await h.restart();
  expect((await status()).state).toBe("signedIn");
  await h.ok("github.signOut", {});
  expect((await status()).state).toBe("signedOut");
  expect(await keychain.read()).toBeNull();
  await until(() => hub.tokens.length === 0);
});

it("ends a sign-in that was refused, cancelled or left, with its listener, and keeps nothing", async () => {
  await start({ limitMs: 300 });
  const left = await hub.authorize(await press());
  expect((await settled("signedOut")).problem).toContain("wasn't finished in time");
  expect(await visit(left)).toBeNull();
  await h.close();

  await start();
  hub.user = "deny";
  expect(await hub.browse(await press())).toContain("cancelled on GitHub");
  expect((await settled("signedOut")).problem).toContain("cancelled on GitHub");

  hub.user = "approve";
  const page = await press();
  const back = await hub.authorize(page);
  // Pressed again while it waits: the same page, not another sign-in.
  expect(await press()).toBe(page);
  await h.ok("github.cancelSignIn", {});
  expect(await status()).toMatchObject({ state: "signedOut", problem: null });
  await until(async () => (await visit(back)) === null);
  expect(asked("POST /login/oauth/access_token")).toBe(0);
  expect(await keychain.read()).toBeNull();
});

it("can't sign in without Mythra's OAuth App, and never quotes a broken file", async () => {
  await start({ app: null });
  expect(await status()).toMatchObject({ state: "signedOut", available: false });
  const r = await h.dispatch("github.signIn", {});
  expect(r.ok ? null : r.error.data.code).toBe("INVALID_STATE");
  expect(opened).toEqual([]);

  const file = join(home, "github-oauth.json");
  const read = (text: string) => {
    writeFileSync(file, text);
    return readOAuthApp({}, file);
  };
  // Notepad and PowerShell put a byte order mark first.
  expect(read('﻿{"clientId": "Ov23liExample", "clientSecret": "5ecre7"}').app).toEqual({
    clientId: "Ov23liExample",
    clientSecret: "5ecre7",
  });
  for (const text of ['{"clientId": "a", "clientSecret": 5ecre7}', '{"clientSecret": "5ecre7"}']) {
    const { app, problem } = read(text);
    expect(app).toBeNull();
    expect(problem).not.toContain("5ecre7");
  }
});

it("makes a private repository and pushes to it, with no secret anywhere else", async () => {
  await start();
  const changes: unknown[] = [];
  const { subscription } = await h.engine.subscribe(
    "github",
    {},
    { wake: () => queueMicrotask(() => changes.push(subscription.take())) },
  );
  const shown = await signIn();
  const made = await create("fresh");
  expect(made.github).toEqual({
    state: "created",
    url: `${hub.site.web}/${FAKE_ACCOUNT.login}/fresh`,
    problem: null,
  });
  const head = git(made.path, "rev-parse", "HEAD");
  expect(git(hub.repoDir("fresh"), "for-each-ref", "--format=%(objectname)")).toBe(head);
  expect(git(made.path, "rev-parse", "@{upstream}")).toBe(head);

  const { token, refreshToken } = (await kept()) as SignIn;
  const rows: unknown[] = [];
  const tables = await h.engine.store.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );
  for (const t of tables) rows.push(await h.engine.store.all(`SELECT * FROM "${t.name}"`));
  const files = readdirSync(join(made.path, ".git"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "latin1"));
  const all = JSON.stringify([made, shown, opened, changes, rows, files, h.errors.map(String)]);
  expect(all).toContain("signedIn");
  for (const secret of [token, refreshToken, hub.app.clientSecret]) {
    expect(secret).toMatch(/^(gh[or]_)?fake/);
    expect(all).not.toContain(secret);
  }
});

it("says what became of the repository, and asks GitHub only once", async () => {
  await start();
  expect((await create("early")).github).toMatchObject({
    state: "notCreated",
    problem: expect.stringContaining("isn't signed in"),
  });
  await signIn();
  hub.repos = "exists";
  expect((await create("taken")).github.problem).toContain("already have a repository named taken");
  hub.repos = "drop";
  expect((await create("lost")).github.state).toBe("unsure");
  expect(asked("POST /api/user/repos")).toBe(2);

  const bad = await h.dispatch("project.create", {
    parent: h.root,
    name: "x",
    github: { name: "--public" },
  });
  expect(bad.ok).toBe(false);
  expect(existsSync(join(h.root, "x"))).toBe(false);
});

// quirk: GIT-038
it("renews a token that's about to end or was refused, once, and keeps the new pair", async () => {
  await start();
  await signIn();
  const first = (await kept()) as SignIn;
  await keychain.write(encodeSignIn({ ...first, expiresAt: Date.now() + 60_000 }));
  await h.restart();
  expect((await create("early")).github).toMatchObject({ state: "created", problem: null });
  const second = (await kept()) as SignIn;
  expect(second.token).toBe(hub.tokens[0]);
  expect(second.refreshToken).not.toBe(first.refreshToken);
  expect(asked("POST /api/user/repos")).toBe(1);

  // GitHub ended it before its time.
  hub.tokens = [];
  expect((await create("refused")).github).toMatchObject({ state: "created", problem: null });
  expect(((await kept()) as SignIn).token).toBe(hub.tokens[0]);
  expect(asked("POST /api/user/repos")).toBe(3);
  expect(asked("POST /login/oauth/access_token")).toBe(3);
});

it("signs out, with the reason, when the sign-in can't be renewed", async () => {
  await start();
  const endsWith = async (change: (s: SignIn) => SignIn, renewals: number) => {
    await signIn();
    const before = asked("POST /login/oauth/access_token");
    await keychain.write(encodeSignIn(change((await kept()) as SignIn)));
    await h.restart();
    hub.tokens = [];
    hub.refresh = [];
    expect((await create(`p${before}`)).github.problem).toContain("no longer accepts");
    expect(await status()).toMatchObject({
      state: "signedOut",
      problem: expect.stringContaining("no longer accepts"),
    });
    expect(await keychain.read()).toBeNull();
    expect(asked("POST /login/oauth/access_token") - before).toBe(renewals);
  };
  // Revoked on GitHub; then a refresh token that's past its own end, which isn't even tried.
  await endsWith((s) => s, 1);
  await endsWith((s) => ({ ...s, expiresAt: 1, refreshExpiresAt: 1 }), 0);
});

it("gives a project it makes the account's identity, and touches no other config", async () => {
  await start();
  expect(await h.query("github.status", {})).toEqual({ identity: "none" });
  await signIn();
  expect(await h.query("github.status", {})).toEqual({ identity: "github" });
  const { path } = await create("mine");
  const email = `${FAKE_ACCOUNT.id}+${FAKE_ACCOUNT.login}@users.noreply.github.com`;
  expect(git(path, "log", "--format=%an <%ae>")).toBe(`${FAKE_ACCOUNT.name} <${email}>`);
  expect(git(path, "config", "--local", "user.email")).toBe(email);
  expect(readFileSync(join(home, ".gitconfig"), "utf8")).toBe("");

  // A folder the user adds is theirs.
  git(h.projectDir, "init", "-q");
  const before = readFileSync(join(h.projectDir, ".git", "config"), "utf8");
  await h.project();
  expect(readFileSync(join(h.projectDir, ".git", "config"), "utf8")).toBe(before);

  // Their own identity wins.
  setIdentity("[user]\n\tname = Sam\n\temail = sam@example.invalid\n");
  const own = await create("own");
  expect(git(own.path, "log", "--format=%ae")).toBe("sam@example.invalid");
  expect(readFileSync(join(own.path, ".git", "config"), "utf8")).not.toContain("[user]");
});

it("falls back to the login for a name Git wouldn't take", () => {
  expect(identityOf({ id: 1, login: "sam", name: "<>.." }).name).toBe("sam");
  expect(identityOf({ id: 1, login: "sam", name: "Zoë <x>" }).name).toBe("Zoë x");
});
