// A project and its repository on GitHub, for a user who's signed in through Mythra (protocol.md §6
// "Remotes" and "Land"), against the stand-in GitHub and with no usable credentials of Git's own and no
// `gh`: a clone, publishing, a push that only the user starts, and a pull request from Land to merged.
import { execFileSync } from "node:child_process";
import {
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
import { createGh } from "@mythra/git";
import type {
  GitHubStatus,
  LandPreview,
  LandRecord,
  ProjectGitHub,
  PullRequestInfo,
  RemoteStatus,
  ThreadSnapshot,
} from "@mythra/protocol";
import { memoryBackend } from "@mythra/voice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type FakeGitHub, fakeGitHub } from "../dev/fake-github.ts";
import { FeatureHarness, until } from "./test-harness.ts";

let home: string;
let hub: FakeGitHub;
let h: FeatureHarness;

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const status = async () =>
  ((await h.engine.snapshot("github")).snapshot as { status: GitHubStatus }).status;
const snap = async (threadId: string) =>
  (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
const remote = (projectId: string) => h.query<RemoteStatus>("git.remote", { projectId });
const requests = (what: RegExp) => hub.requests.filter((r) => what.test(r)).length;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mythra-remotes-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, "xdg"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  writeFileSync(
    join(home, ".gitconfig"),
    "[user]\n\tname = Sam\n\temail = sam@example.invalid\n[init]\n\tdefaultBranch = main\n",
  );
  hub = await fakeGitHub(home);
  h = await FeatureHarness.start({
    git: true,
    claude: {
      turns: [
        {
          steps: [
            { op: "approval", id: "a1", title: "Edit files?" },
            { op: "text", text: "done" },
          ],
        },
      ],
    },
    land: { gh: createGh({ command: [join(home, "no-gh")] }) },
    github: {
      backend: memoryBackend(),
      app: hub.app,
      site: hub.site,
      open: async (url) => void hub.browse(url),
    },
  });
});
afterEach(async () => {
  await h.close();
  await hub.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

async function signIn() {
  await h.ok("github.signIn", {});
  await until(async () => (await status()).state === "signedIn");
}

/** The harness's project, with `acme/web` on GitHub as origin and `main` pushed to it. */
async function onGitHub(): Promise<string> {
  const bare = await hub.addRepo("acme/web");
  sh(h.projectDir, "push", "-q", bare, "main");
  sh(h.projectDir, "remote", "add", "origin", `${hub.site.web}/acme/web.git`);
  return bare;
}

it("clones a repository of the account's as a new project, and leaves nothing when it can't", async () => {
  await onGitHub();
  const clone = (source: string, name: string) =>
    h.dispatch("project.clone", { parent: h.root, source, name });
  expect(await clone("acme/web", "early")).toMatchObject({
    ok: false,
    error: { data: { details: { state: "signIn" } } },
  });
  expect(existsSync(join(h.root, "early"))).toBe(false);

  await signIn();
  const { repositories } = await h.query<{ repositories: { name: string }[] }>(
    "github.repositories",
    {},
  );
  expect(repositories.map((r) => r.name)).toEqual(["acme/web"]);
  const { projectId, path, problem } = await h.ok<{
    projectId: string;
    path: string;
    problem: null;
  }>("project.clone", { parent: h.root, source: "acme/web", name: "web" });
  expect(problem).toBeNull();
  expect(readFileSync(join(path, "notes.txt"), "utf8").trim()).toBe("hello");
  expect(await remote(projectId)).toMatchObject({ repo: "acme/web", ahead: 0, behind: 0 });
  expect((await status()).clone).toBeUndefined();

  // A folder the user had made for it stays, empty.
  mkdirSync(join(h.root, "mine"));
  expect((await clone("acme/none", "mine")).ok).toBe(false);
  expect(readdirSync(join(h.root, "mine"))).toEqual([]);
});

it("stops a clone when asked, and removes its folder", async () => {
  await onGitHub();
  await signIn();
  let stopped = false;
  // GitHub takes its time over the first answer.
  hub.hold = async () => {
    if (!stopped) await h.ok("github.cancelClone", {});
    stopped = true;
  };
  const r = await h.dispatch("project.clone", { parent: h.root, source: "acme/web", name: "web" });
  expect(r).toMatchObject({ ok: false, error: { data: { details: { state: "cancelled" } } } });
  expect(existsSync(join(h.root, "web"))).toBe(false);
});

it("publishes a project once, private, and pushes only what the user saw", async () => {
  await signIn();
  const projectId = await h.project();
  expect(await remote(projectId)).toMatchObject({ branch: "main", remote: null, repo: null });
  const args = { projectId, name: "notes", private: true };
  const { github } = await h.ok<{ github: ProjectGitHub }>("project.publish", args);
  expect(github).toMatchObject({ state: "created", problem: null });
  expect(hub.repositories.repos.get("sam-rivera/notes")?.private).toBe(true);
  expect((await h.dispatch("project.publish", args)).ok).toBe(false);
  expect(requests(/^POST \/api\/user\/repos$/)).toBe(1);

  const bare = hub.repoDir("notes");
  const there = () => sh(bare, "rev-parse", "main");
  const commit = (text: string) => {
    writeFileSync(join(h.projectDir, "notes.txt"), text);
    sh(h.projectDir, "commit", "-q", "-am", text);
  };
  const first = there();
  commit("two");
  const seen = await remote(projectId);
  expect(seen).toMatchObject({ remote: "origin", tip: first, ahead: 1, behind: 0, problem: null });
  expect(there()).toBe(first);
  const push = (s: RemoteStatus) =>
    h.dispatch("git.push", { projectId, branch: s.branch, commit: s.commit, tip: s.tip });
  commit("three");
  expect(await push(seen)).toMatchObject({ ok: false, error: { data: { code: "STALE_SOURCE" } } });
  expect(there()).toBe(first);
  expect(await push(await remote(projectId))).toMatchObject({
    result: { result: { state: "pushed", problem: null } },
  });
  expect(there()).toBe(sh(h.projectDir, "rev-parse", "main"));

  // Someone else's commit is never overwritten.
  const mine = await remote(projectId);
  const tree = sh(bare, "rev-parse", "main^{tree}");
  const theirs = sh(
    bare,
    "-c",
    "user.name=A",
    "-c",
    "user.email=a@b.c",
    ...["commit-tree", tree, "-p", "main", "-m", "theirs"],
  );
  sh(bare, "update-ref", "refs/heads/main", theirs);
  commit("four");
  const now = await remote(projectId);
  expect(now).toMatchObject({ ahead: 1, behind: 1 });
  expect(await push({ ...now, tip: mine.tip })).toMatchObject({
    result: { result: { state: "rejected" } },
  });
  expect(there()).toBe(theirs);
});

// quirk: GIT-053
it("says when a push needs the project trusted, and pushes once it is", async () => {
  const projectId = await h.project();
  const trust = async (trusted: boolean) =>
    h.ok(
      "project.trust",
      { projectId, trusted },
      { expectRev: await h.rev("projects", projectId) },
    );
  await trust(false);
  const bare = join(home, "folder.git");
  sh(home, "init", "-q", "--bare", bare);
  sh(h.projectDir, "remote", "add", "origin", bare);
  const s = await remote(projectId);
  expect(s).toMatchObject({ tip: null, problem: null });
  const args = { projectId, branch: s.branch, commit: s.commit, tip: s.tip };
  expect(await h.ok("git.push", args)).toMatchObject({ state: "failed", trust: true });
  await trust(true);
  expect(await h.ok("git.push", args)).toEqual({ state: "pushed", problem: null, signIn: false });
});

async function keptAttempt(projectId: string) {
  const { threadId } = await h.ok<{ threadId: string }>("thread.create", {
    projectId,
    binding: { provider: "claude", model: "fake-model", permissionMode: "ask" },
    checkout: { kind: "newWorktree" },
    message: { text: "Change the notes" },
  });
  const ask = await until(async () =>
    (await snap(threadId)).requests.find((r) => r.state === "open"),
  );
  writeFileSync(join((await snap(threadId)).checkout?.path ?? "", "notes.txt"), "changed\n");
  const answer = { kind: "approval", optionId: "allow" };
  await h.ok("request.answer", { requestId: ask.id, answer }, { expectRev: ask.rev });
  const receipt = await until(async () => (await snap(threadId)).latestReceipt);
  const args = { threadId, receiptId: receipt.id, message: "Change the notes\n\nKept." };
  await h.ok("attempt.keep", args, { expectRev: (await snap(threadId)).thread.rev });
  return threadId;
}

// quirk: GIT-043
it("opens a pull request and merges it once confirmed, all with the sign-in; then main follows", async () => {
  const bare = await onGitHub();
  const projectId = await h.project();
  const threadId = await keptAttempt(projectId);
  const preview = () => h.query<LandPreview>("land.preview", { threadId });
  expect((await preview()).pr).toMatchObject({ available: false, signIn: true });
  await signIn();
  const p = await preview();
  expect(p.pr).toMatchObject({ available: true, via: "mythra", repo: "acme/web", base: "main" });
  const rev = async () => ({ expectRev: (await snap(threadId)).thread.rev });
  const args = { threadId, mode: "pr", target: p.target, previewId: p.previewId };
  await h.ok("land.start", args, await rev());
  const open = await until(async (): Promise<LandRecord | null> => {
    const l = (await snap(threadId)).thread.land;
    return l && ["prOpen", "failed", "conflict"].includes(l.state) ? l : null;
  });
  expect(open).toMatchObject({ state: "prOpen", pr: { number: 1 } });
  expect(hub.repositories.pulls[0]).toMatchObject({ title: "Change the notes", body: "Kept." });

  const info = () => h.query<PullRequestInfo>("land.pullRequest", { threadId });
  const [pull] = hub.repositories.pulls;
  if (!pull) throw new Error("no pull request");
  pull.mergeState = "blocked";
  expect((await info()).blocked).toContain("rules don't allow it yet");
  delete pull.mergeState;
  const shown = await info();
  expect(shown).toMatchObject({ methods: ["squash", "merge"], blocked: null, state: "open" });

  const main = sh(bare, "rev-parse", "main");
  const merge = async (head: string) =>
    h.dispatch("land.mergePullRequest", { threadId, method: "squash", head }, await rev());
  expect(await merge("1".repeat(40))).toMatchObject({
    ok: false,
    error: { data: { details: { state: "notMerged" } } },
  });
  expect(sh(bare, "rev-parse", "main")).toBe(main);

  // GitHub merges it, and the answer is lost: nothing asks again until the user does.
  hub.repositories.dropMerge = true;
  expect(await merge(shown.head)).toMatchObject({
    ok: true,
    result: { result: { unknown: true } },
  });
  expect((await snap(threadId)).thread.land?.pr?.merge).toMatchObject({ state: "unknown" });
  expect(requests(/^PUT .*\/merge$/)).toBe(2);
  expect(await merge(shown.head)).toMatchObject({
    ok: true,
    result: { result: { state: "landed", unknown: false } },
  });
  expect(sh(h.projectDir, "rev-parse", "main")).toBe(sh(bare, "rev-parse", "main"));
  expect(readFileSync(join(h.projectDir, "notes.txt"), "utf8").trim()).toBe("changed");
  expect((await snap(threadId)).checkout?.removedAt).toBeTruthy();
});
