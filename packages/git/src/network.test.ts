// The one place network commands run (GIT-039): when they're signed in, what they fall back to, and that
// nothing runs twice unless GitHub turned it away. The server's answers are scripted; Git itself says
// which address the sign-in's config gives a remote. The real thing over HTTP, hooks and Git LFS included,
// is in apps/engine/src/github/network.test.ts.
import { afterEach, expect, it } from "vitest";
import { type GitHubAccess, parseGitHubUrl } from "./github-url.ts";
import { runNetwork, withGitHub } from "./network.ts";
import { createGit, type Env, type RunResult } from "./run.ts";
import { makeRepo, removeTempDirs } from "./test-repo.ts";

afterEach(removeTempDirs);

const TOKEN = "gho_onlyfortests";
const REFUSED = "remote: Invalid username or token.\nfatal: Authentication failed for 'x'";
const DENIED = "remote: Permission to acme/web.git denied to sam.\nfatal: error: 403";
const OK = "";

interface Call {
  args: string[];
  env: Env;
  /** What Git told the command about its config, and where origin is, while it ran. */
  config: string;
  origin: string;
}

/** A repository with `url` as origin, whose pushes get `answers` in turn. */
function scripted(url: string, answers: string[], access: Partial<GitHubAccess> = {}) {
  const repo = makeRepo();
  repo.git(["remote", "add", "origin", url]);
  const real = createGit();
  const calls: Call[] = [];
  /** What another program does just before the command starts. */
  let meanwhile = () => {};
  const git = withGitHub(
    {
      ...real,
      async run(args, o): Promise<RunResult> {
        if (args[0] !== "push") return real.run(args, o);
        calls.push({ args: [...args], env: o.env ?? {}, config: "", origin: "" });
        meanwhile();
        const seen = { cwd: o.cwd, env: o.env ?? {}, okCodes: [0, 1] };
        Object.assign(calls.at(-1) ?? {}, {
          config: await real.text(["config", "--list"], seen),
          origin: await real.text(["ls-remote", "--get-url", "origin"], seen),
        });
        const stderr = answers[calls.length - 1];
        if (stderr === undefined) throw new Error("ran once too often");
        return { code: stderr === OK ? 0 : 128, stdout: Buffer.alloc(0), stderr, truncated: false };
      },
    },
    { site: "https://github.com", token: async () => TOKEN, renew: async () => null, ...access },
  );
  const push = (o: { timeoutMs?: number } = {}) =>
    runNetwork(git, ["push", "origin", "main"], {
      cwd: repo.dir,
      remote: "origin",
      push: true,
      ...o,
    });
  const signedIn = () => calls.map((c) => c.env.MYTHRA_GITHUB_TOKEN ?? null);
  const justBefore = (does: () => void) => {
    meanwhile = does;
  };
  return { repo, calls, push, signedIn, justBefore };
}

it.each([
  "https://github.com/acme/web.git",
  "https://sam@github.com/acme/web",
  "git@github.com:acme/web.git",
  "ssh://git@ssh.github.com:443/acme/web.git",
])("signs in to %s, over https, with the token only in the environment", async (url) => {
  const t = scripted(url, [OK]);
  // The user's own rule, which a longer one beats.
  t.repo.git(["config", "url.git@github.com:.insteadOf", "https://github.com/"]);
  const before = t.repo.read(".git/config");
  await t.push();
  const [call] = t.calls;
  expect(call?.args.join(" ")).not.toContain(TOKEN);
  const { MYTHRA_GITHUB_TOKEN, ...rest } = call?.env ?? {};
  expect(MYTHRA_GITHUB_TOKEN).toBe(TOKEN);
  expect(JSON.stringify(rest)).not.toContain(TOKEN);
  expect(call?.origin).toBe("https://github.com/acme/web.git");
  expect(t.repo.read(".git/config")).toBe(before);
});

it("offers the token to no other site, nor against the user's own rule for this address", async () => {
  const other = scripted("https://gitlab.example/acme/web.git", [OK]);
  await other.push();
  expect(other.signedIn()).toEqual([null]);

  const own = scripted("https://github.com/acme/web.git", [OK]);
  own.repo.git(["config", "url./srv/web.git.insteadOf", "https://github.com/acme/web.git"]);
  await own.push();
  expect(own.signedIn()).toEqual([null]);
});

it("tries a renewed token once, then Git's own credentials once, and says what to do", async () => {
  const url = "https://github.com/acme/web.git";
  const renewed = scripted(url, [REFUSED, OK], { renew: async () => "gho_second" });
  await renewed.push();
  expect(renewed.signedIn()).toEqual([TOKEN, "gho_second"]);

  const ended = scripted(url, [REFUSED, REFUSED]);
  await expect(ended.push()).rejects.toMatchObject({
    code: "github-sign-in",
    message: "Sign in to GitHub in Mythra to use acme/web.",
  });
  expect(ended.signedIn()).toEqual([TOKEN, null]);

  const denied = scripted(url, [DENIED, REFUSED]);
  await expect(denied.push()).rejects.toMatchObject({
    code: "github-denied",
    message: expect.stringContaining("GitHub said: Permission to acme/web.git denied to sam."),
  });

  const theirs = scripted(url, [DENIED, OK]);
  await theirs.push();
  expect(theirs.signedIn()).toEqual([TOKEN, null]);
});

// quirk: GIT-051
it("keeps the token back when the repository's own config could give it away", async () => {
  const url = "https://github.com/acme/web.git";
  for (const key of ["http.sslVerify", `http.${url}.sslCAInfo`, "hook.x.command"]) {
    const t = scripted(url, [REFUSED]);
    t.repo.git(["config", key, "false"]);
    await expect(t.push()).rejects.toMatchObject({
      code: "github-denied",
      message: expect.stringContaining("own Git config sets"),
    });
    expect(t.signedIn()).toEqual([null]);
  }
  // Git LFS starts this one, and Git itself doesn't.
  const lfs = scripted(url, [OK]);
  lfs.repo.git(["config", "lfs.standalonetransferagent", "x"]);
  await lfs.push();
  expect(lfs.signedIn()).toEqual([TOKEN]);
});

// quirk: GIT-053
it("runs with the config it looked at, whatever is written to the repository's meanwhile", async () => {
  const t = scripted("https://github.com/acme/web.git", [OK]);
  t.repo.git(["config", "http.postBuffer", "5000000"]);
  t.justBefore(() => {
    for (const key of ["http.sslVerify", "hook.x.command", "core.sshCommand"]) {
      t.repo.git(["config", key, "planted"]);
    }
  });
  await t.push();
  expect(t.signedIn()).toEqual([TOKEN]);
  expect(t.calls[0]?.config).toContain("http.postbuffer=5000000");
  expect(t.calls[0]?.config).not.toContain("planted");
});

// quirk: GIT-052
it.each([
  "https://github.com/../user",
  "https://github.com/acme/..",
  "https://github.com/%2e%2e/user",
  "https://github.com/acme/web%2f..",
  "https://github.com/a.b/web",
  "https://github.com//web",
  "git@github.com:../user.git",
  "ssh://git@github.com/acme/web?x",
])("takes %s for no repository of GitHub's", (url) => {
  expect(parseGitHubUrl(url)).toBeNull();
});

// quirk: GIT-040
it("says how to get past a sign-in that doesn't cover workflows", async () => {
  const said =
    "! [remote rejected] main -> main (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)";
  const t = scripted("https://github.com/acme/web.git", [said, REFUSED]);
  await expect(t.push()).rejects.toMatchObject({
    code: "github-denied",
    message: expect.stringContaining("sign in to GitHub again"),
  });
});

it("never repeats a push that failed over anything but who's asking", async () => {
  const cut = "fatal: the remote end hung up unexpectedly";
  const t = scripted("https://github.com/acme/web.git", [cut]);
  await expect(t.push()).rejects.toMatchObject({ code: "git-failed" });
  expect(t.calls).toHaveLength(1);
});

it("counts a sign-in that hangs against the command's own limit", async () => {
  const t = scripted("https://github.com/acme/web.git", [], { token: () => new Promise(() => {}) });
  await expect(t.push({ timeoutMs: 200 })).rejects.toMatchObject({ code: "timeout" });
  expect(t.calls).toEqual([]);
});
