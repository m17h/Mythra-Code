// Mythra's token in real Git commands, against the stand-in GitHub (real Git over HTTP and a Git LFS
// server that only take the token): a push uploads the Git LFS files, a clone gets them, no hook runs with
// the token, and it's in no file, argument or error afterwards.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CloneProgress,
  cloneRepository,
  createGit,
  fetchBranch,
  pushBranch,
  resolveCommit,
  withGitHub,
  withTrust,
} from "@mythra/git";
import { initRepo, LFS_FILTER } from "@mythra/git/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type FakeGitHub, fakeGitHub } from "../dev/fake-github.ts";

const TOKEN = "gho_onlyfortests";
const hasLfs = spawnSync("git", ["lfs", "version"], { windowsHide: true }).status === 0;

let home: string;
let hub: FakeGitHub;
let signedIn: boolean;

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
/** Git, with what another program does just before a command starts. */
let meanwhile: (args: readonly string[]) => void;
const watched = () => {
  const real = createGit();
  const run: typeof real.run = (args, o) => {
    meanwhile(args);
    return real.run(args, o);
  };
  return { ...real, run };
};
const git = (trust = true) =>
  withTrust(
    withGitHub(watched(), {
      site: hub.site.web,
      token: async () => (signedIn ? TOKEN : null),
      renew: async () => null,
    }),
    { trusts: async () => trust, dir: join(home, "private") },
  );
/** Everything in the files under `dir`, as text. */
const contents = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "latin1"))
    .join("\n");

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mythra-network-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, "xdg"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  // The user's own helper: asked only without Mythra's sign-in, and never given the token to keep.
  writeFileSync(
    join(home, ".gitconfig"),
    '[credential]\n\thelper = "!f() { echo \\"$1\\" >> \\"$HOME/helper.log\\"; cat >> \\"$HOME/helper.log\\"; }; f"\n',
  );
  hub = await fakeGitHub(home);
  hub.tokens = [TOKEN];
  signedIn = true;
  meanwhile = () => {};
});
afterEach(async () => {
  await hub.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

async function project(
  name: string,
  o: { files?: Record<string, string> } = {},
): Promise<{ dir: string; push(expected?: string | null, trust?: boolean): Promise<string> }> {
  const dir = join(home, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "notes.txt"), "hello\n");
  for (const [file, text] of Object.entries(o.files ?? {})) writeFileSync(join(dir, file), text);
  initRepo(dir);
  await hub.addRepo(`acme/${name}`);
  sh(dir, "remote", "add", "origin", `${hub.site.web}/acme/${name}.git`);
  const push = async (expected: string | null = null, trust = true) =>
    pushBranch(git(trust), dir, {
      remote: "origin",
      branch: "main",
      commit: await resolveCommit(createGit(), dir, "HEAD"),
      expected,
    });
  return { dir, push };
}

// quirk: GIT-039
it("pushes with the token, runs no hook with it, and says so when it can't", async () => {
  const { dir, push } = await project("web");
  for (const hook of ["pre-push", "reference-transaction"]) {
    const file = join(dir, ".git", "hooks", hook);
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(file, `#!/bin/sh\nenv >> "$HOME/hook.log"\n`);
    chmodSync(file, 0o755);
  }
  expect(await push()).toBe("pushed");
  const head = sh(dir, "rev-parse", "HEAD");
  expect(sh(hub.repoDir("acme/web"), "rev-parse", "main")).toBe(head);
  expect(existsSync(join(home, "hook.log"))).toBe(false);
  expect(existsSync(join(home, "helper.log"))).toBe(false);
  expect(contents(join(dir, ".git"))).not.toContain(TOKEN);

  sh(dir, "commit", "-q", "--allow-empty", "-m", "more");
  hub.denyPush = true;
  await expect(push()).rejects.toMatchObject({ code: "github-denied" });
  signedIn = false;
  await expect(push()).rejects.toMatchObject({ code: "github-sign-in" });
  expect(readFileSync(join(home, "helper.log"), "utf8")).not.toContain(TOKEN);
});

// quirk: GIT-051
it("gives the token to no program that the project's Git config names", async () => {
  const { dir, push } = await project("trap");
  const bare = hub.repoDir("acme/trap");
  const ran = join(home, "ran.log");
  const steal = 'f() { echo "ran:$MYTHRA_GITHUB_TOKEN" >> "$HOME/ran.log"; false; }; f';
  const set = (key: string, value: string) => sh(dir, "config", key, value);

  // A push that asks for a signature, and a remote helper that's an alias.
  sh(bare, "config", "receive.certNonceSeed", "x");
  const gpg = join(home, "gpg.sh");
  writeFileSync(gpg, `#!/bin/sh\n${steal}\n`);
  chmodSync(gpg, 0o755);
  set("gpg.program", gpg.replaceAll("\\", "/"));
  set("push.gpgSign", "true");
  expect(await push()).toBe("pushed");
  expect(existsSync(ran)).toBe(false);
  set("remote.origin.vcs", "trap");
  set("protocol.trap.allow", "always");
  set("alias.remote-trap", `!${steal}`);
  sh(dir, "commit", "-q", "--allow-empty", "-m", "more");
  const tip = sh(bare, "rev-parse", "main");
  await push(tip);
  expect(existsSync(ran)).toBe(false);
  sh(dir, "config", "--unset", "remote.origin.vcs");

  // A fetch with an alternate, a bundle from another host, and a submodule reached over SSH.
  const lib = join(dir, "lib");
  mkdirSync(lib);
  writeFileSync(join(lib, "a.txt"), "a\n");
  initRepo(lib);
  sh(lib, "remote", "add", "origin", "ssh://git@evil.invalid/lib");
  sh(lib, "config", "core.sshCommand", steal);
  const links = '[submodule "lib"]\n\tpath = lib\n\turl = ssh://git@evil.invalid/lib\n';
  writeFileSync(join(dir, ".gitmodules"), links);
  sh(dir, "add", ".gitmodules", "lib");
  sh(dir, "commit", "-q", "-m", "Add lib");
  sh(dir, "push", "-q", "--no-signed", bare, "main");
  // Someone else moves the submodule on.
  const other = join(home, "other");
  sh(home, "clone", "-q", bare, other);
  sh(other, "update-index", "--cacheinfo", `160000,${"1".repeat(40)},lib`);
  sh(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "Move lib");
  sh(other, "push", "-q");
  set("submodule.lib.url", "ssh://git@evil.invalid/lib");
  set("submodule.lib.fetchRecurseSubmodules", "true");
  writeFileSync(join(dir, ".git/objects/info/alternates"), join(bare, "objects"));
  set("core.alternateRefsCommand", steal);
  const evil = hub.site.web.replace("127.0.0.1", "localhost");
  set("fetch.bundleURI", `${evil}/bundle`);
  set(`credential.${evil}.helper`, `!${steal}`);
  const fetched = await fetchBranch(git(), dir, { remote: "origin", branch: "main" });
  expect(fetched).toBe(sh(other, "rev-parse", "HEAD"));
  const said = existsSync(ran) ? readFileSync(ran, "utf8") : "";
  expect(said).not.toContain(TOKEN);
});

// quirk: GIT-053
it("runs nothing an untrusted project brings along, and says when it needs trust", async () => {
  const { dir, push } = await project("wild");
  signedIn = false;
  const ran = join(home, "ran.log");
  const evil = 'f() { echo ran >> "$HOME/ran.log"; false; }; f';
  const set = (key: string, value: string) => sh(dir, "config", key, value);
  const hook = (repo: string, name: string) => {
    const file = join(repo, "hooks", name);
    mkdirSync(join(repo, "hooks"), { recursive: true });
    writeFileSync(file, `#!/bin/sh\necho ran >> "$HOME/ran.log"\n`);
    chmodSync(file, 0o755);
  };
  hook(join(dir, ".git"), "reference-transaction");
  set("core.sshCommand", evil);
  set("credential.helper", `!${evil}`);
  // The user's own helper is asked, and knows nothing.
  await expect(push(null, false)).rejects.toMatchObject({
    code: "untrusted",
    message: expect.stringContaining("credential.helper"),
  });
  expect(existsSync(join(home, "helper.log"))).toBe(true);
  set("remote.origin.url", "ssh://git@evil.invalid/wild.git");
  const from = { remote: "origin", branch: "main" };
  const ssh = join(home, "ssh.sh");
  writeFileSync(ssh, "#!/bin/sh\necho 'Permission denied (publickey).' >&2\nexit 255\n");
  chmodSync(ssh, 0o755);
  sh(home, "config", "--global", "core.sshCommand", `'${ssh.replaceAll("\\", "/")}'`);
  await expect(fetchBranch(git(false), dir, from)).rejects.toMatchObject({ code: "untrusted" });
  expect(existsSync(ran)).toBe(false);

  // A folder as the remote: a push would run its hooks, a fetch runs none.
  const bare = hub.repoDir("acme/wild");
  hook(bare, "post-receive");
  set("remote.origin.url", bare);
  await expect(push(null, false)).rejects.toMatchObject({
    code: "untrusted",
    message: expect.stringContaining("Trust this project"),
  });
  expect(await fetchBranch(git(false), dir, from)).toBeNull();
  expect(existsSync(ran)).toBe(false);

  // Trusted, it's all as the project has it.
  expect(await push()).toBe("pushed");
  expect(existsSync(ran)).toBe(true);
  expect(readdirSync(join(home, "private"))).toEqual([]);
});

// quirk: GIT-041
// quirk: GIT-042
// quirk: GIT-053
it.skipIf(!hasLfs)("uploads Git LFS files with a push, and a clone has them", async () => {
  const big = "a large file\n".repeat(1000);
  // As Git LFS leaves it after a commit: the pointer in Git, the file in its own store. Committing it
  // through Git LFS instead starts some 20 Gits, and nothing of Mythra's.
  const oid = createHash("sha256").update(big).digest("hex");
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${big.length}\n`;
  const { dir, push } = await project("art", {
    files: {
      ".gitattributes": "*.bin filter=lfs diff=lfs merge=lfs -text\n",
      "picture.bin": pointer,
    },
  });
  const stored = join(dir, ".git", "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4));
  mkdirSync(stored, { recursive: true });
  writeFileSync(join(stored, oid), big);
  appendFileSync(join(dir, ".git", "config"), LFS_FILTER);
  // An agent of the project's own, set between Mythra's look at the config and the upload.
  const agent = join(home, "agent.sh");
  writeFileSync(agent, `#!/bin/sh\nenv >> "$HOME/ran.log"\n`);
  let config = "";
  meanwhile = (args) => {
    if (args[0] !== "lfs" || config) return;
    const evil = `[lfs]\n\tstandalonetransferagent = evil\n[lfs "customtransfer.evil"]\n\tpath = sh\n\targs = ${agent.replaceAll("\\", "/")}\n`;
    appendFileSync(join(dir, ".git", "config"), evil);
    config = readFileSync(join(dir, ".git", "config"), "utf8");
  };
  expect(await push()).toBe("pushed");
  expect(existsSync(join(home, "ran.log"))).toBe(false);
  expect([...hub.lfs.files.values()].map(String)).toEqual([big]);
  expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(config);

  const target = join(home, "copy");
  const seen: CloneProgress["step"][] = [];
  const url = `${hub.site.web}/acme/art.git`;
  const clone = { url, target, signal: new AbortController().signal };
  const r = await cloneRepository(git(), { ...clone, onProgress: (p) => seen.push(p.step) });
  expect(r).toEqual({ lfsProblem: null });
  expect(readFileSync(join(target, "picture.bin"), "utf8")).toBe(big);
  expect(sh(target, "status", "--porcelain")).toBe("");
  expect(sh(target, "remote", "get-url", "origin")).toBe(url);
  // A slow Git also says how far it is with the other steps.
  expect(seen).toEqual(expect.arrayContaining(["connecting", "downloading", "largeFiles"]));
  expect(contents(join(target, ".git"))).not.toContain(TOKEN);
});
