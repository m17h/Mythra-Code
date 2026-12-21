// Where Codex may write, and where its app-server starts: the writable-root guard and the neutral
// start folder. quirk: CODEX-032, CODEX-057
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { isProviderError } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxPolicy } from "./config.ts";
import { guardWritableRoots, linkedWorktree, writableRoots } from "./sandbox.ts";
import { FakeCodex, fakeOpenOptions } from "./testing/fake-script.ts";

const top = mkdtempSync(join(tmpdir(), "mythra-codex-roots-"));
const fake = new FakeCodex();
afterAll(async () => {
  await fake.cleanup();
  rmSync(top, { recursive: true, force: true, maxRetries: 5 });
});

const home = join(top, "home", "me");
const proj = join(home, "proj");
mkdirSync(proj, { recursive: true });

/** The refusal `fn` throws: always `unsupported`, which tells the engine nothing was sent. */
function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(isProviderError(err, "unsupported")).toBe(true);
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

/** Real Git, away from the user's own config and hooks. */
const git = (args: string[], cwd: string) => {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  execFileSync("git", ["-c", "commit.gpgSign=false", ...args], {
    cwd,
    env: {
      ...env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(top, "no-gitconfig"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
    stdio: "ignore",
  });
};
const real = (p: string) => realpathSync.native(p).toLowerCase();

describe("writable roots", () => {
  it("refuses a drive, the home folder, a folder above it, and anything outside the checkout", () => {
    expect(writableRoots(proj, home)).toEqual([proj]);
    expect(refusal(() => writableRoots(home, home))).toMatch(/it's your home folder/);
    expect(refusal(() => writableRoots(dirname(home), home))).toMatch(/holds your home folder/);
    expect(refusal(() => writableRoots(parse(top).root, home))).toMatch(/whole drive/);
    const elsewhere = join(top, "elsewhere");
    mkdirSync(elsewhere);
    expect(
      refusal(() => guardWritableRoots([proj, elsewhere], { cwd: proj, home, gitCommonDir: null })),
    ).toMatch(/outside this thread's checkout/);
    // A junction (a symlink off Windows) is judged by where it leads.
    const link = join(top, "link-to-home");
    symlinkSync(home, link, process.platform === "win32" ? "junction" : "dir");
    expect(refusal(() => writableRoots(link, home))).toMatch(/it's your home folder/);
    // Only the sandboxed write mode (Edit files) has roots to guard. Ask first has no sandbox,
    // like Full access, so the guard never throws for it (decisions/0009).
    expect(sandboxPolicy("full", home, home)).toEqual({ type: "dangerFullAccess" });
    expect(sandboxPolicy("ask", home, home)).toEqual({ type: "dangerFullAccess" });
    expect(sandboxPolicy("read-only", home, home)).toMatchObject({ type: "readOnly" });
    expect(refusal(() => sandboxPolicy("auto", home, home))).toMatch(/Nothing was sent/);
  });

  it("adds a linked worktree's Git common dir only when Git's own back-link confirms it", () => {
    const main = join(proj, "main");
    const wt = join(proj, "wt");
    mkdirSync(main);
    git(["init", "-q", "--template=", "-b", "main"], main);
    git(["commit", "-q", "--allow-empty", "-m", "init"], main);
    git(["worktree", "add", "-q", wt], main);
    expect(linkedWorktree(main)).toBeNull();
    const roots = writableRoots(wt, home);
    expect(roots.map(real)).toEqual([real(wt), real(join(main, ".git"))]);

    // A `.git` file a sandboxed command rewrote can't name another folder as its Git data.
    const docs = join(home, "Documents");
    mkdirSync(join(proj, "evil", "fake"), { recursive: true });
    mkdirSync(docs);
    writeFileSync(join(proj, "evil", ".git"), "gitdir: fake\n");
    writeFileSync(join(proj, "evil", "fake", "commondir"), `${docs}\n`);
    writeFileSync(join(proj, "evil", "fake", "gitdir"), `${join(proj, "evil", ".git")}\n`);
    expect(refusal(() => writableRoots(join(proj, "evil"), home))).toMatch(/git worktree repair/);
    // Nor borrow a real repository's admin folder that belongs to another checkout.
    const admin = readFileSync(join(wt, ".git"), "utf8")
      .replace(/^gitdir:\s*/, "")
      .trim();
    mkdirSync(join(proj, "borrow"));
    writeFileSync(join(proj, "borrow", ".git"), `gitdir: ${admin}\n`);
    expect(linkedWorktree(join(proj, "borrow"))).toMatchObject({ linked: false });
  });
});

describe("the app-server's start folder", () => {
  it("is Mythra's own empty folder, never the home folder; a broad one is refused", async () => {
    const cwdPath = fake.path("server-cwd.txt");
    const a = fake.adapter({ turns: [], cwdPath });
    const s = await a.open(fakeOpenOptions());
    await s.close();
    const started = readFileSync(cwdPath, "utf8");
    expect(real(started)).toBe(real(fake.path("server")));
    expect(real(started)).not.toBe(real(homedir()));
    expect(readdirSync(started)).toEqual([]);

    const err = await fake
      .adapter({ turns: [] }, { serverFolder: homedir() })
      .open(fakeOpenOptions())
      .catch((e: unknown) => e);
    expect(isProviderError(err, "unsupported")).toBe(true);
    expect((err as Error).message).toMatch(/start folder .* is your home folder/);
  });

  it("refuses a thread in the home folder before any process or request, in sandboxed modes", async () => {
    const log = fake.path("home-thread.log");
    const a = fake.adapter({ turns: [], logPath: log }, { homeDir: home });
    const err = await a
      .open(fakeOpenOptions({ cwd: home, permissionMode: "auto" }))
      .catch((e: unknown) => e);
    expect(isProviderError(err, "unsupported")).toBe(true);
    expect(() => readFileSync(log)).toThrow();
    // Ask first and Full access have no sandbox and no roots to guard.
    for (const permissionMode of ["ask", "full"]) {
      const s = await a.open(fakeOpenOptions({ cwd: home, permissionMode }));
      await s.close();
    }
  });
});
