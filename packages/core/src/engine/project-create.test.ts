// project.create (M3.16, decisions/0017): a new folder under a chosen parent, always a fresh Git
// repository with a first commit, and optionally a private one on GitHub (a scripted `gh` and a local
// folder as the remote, never the real ones), adopted as a project; and where its threads work. An existing folder is used only when empty, so nothing is adopted by accident.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Gh, GhError, type GhResult } from "@mythra/git";
import type {
  CommandName,
  FileSearchResult,
  HandoffPreview,
  PlanBoard,
  Project,
  ProjectGitHub,
  SnapshotOf,
} from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folderNameProblem } from "./handlers/project-folder.ts";
import { Harness, principal, until } from "./testing/harness.ts";

let h: Harness;
let home: string;
/** The user's global Git config: this test's own, so the real one is neither read nor needed. */
const setIdentity = (config: string) => writeFileSync(join(home, ".gitconfig"), config);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mythra-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, "xdg"));
  setIdentity("[user]\n\tname = Sam\n\temail = sam@example.invalid\n");
});
afterEach(async () => {
  await h?.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

/** Starts a thread as New thread does, waits for its turn, and gives what the user would see. */
async function firstThread(projectId: string) {
  const t = await h.newThread(projectId, "hello", { kind: "newWorktree" });
  const status = await until(async () => {
    const s = (await h.turn(t.threadId, t.turnId as string)).status;
    return ["queued", "starting", "running"].includes(s) ? null : s;
  });
  const s = await h.thread(t.threadId);
  const notices = s.items.flatMap((i) => (i.type === "notice" ? [i.text] : []));
  return { status, checkout: s.checkout, notices };
}

const project = async (id: string) =>
  JSON.parse(
    (await h.engine.store.get<{ doc: string }>("SELECT doc FROM projects WHERE id = ?", [id]))
      ?.doc ?? "null",
  ) as Project;

it("creates the folder and a repository, and adopts it", async () => {
  h = await Harness.start({ turns: [] });
  const parent = dirname(h.projectDir);
  const r = await h.ok<{ projectId: string; path: string }>("project.create", {
    parent,
    name: "fresh",
  });
  expect(existsSync(join(parent, "fresh", ".git"))).toBe(true);
  const p = await project(r.projectId);
  expect(p).toMatchObject({ name: "fresh", kind: "git", path: r.path });
  expect(r.path.toLowerCase()).toBe(join(parent, "fresh").toLowerCase());
});

it("still makes the project when GitHub refuses or never answers, and asks only once", async () => {
  const calls: string[] = [];
  const answers: (() => Promise<GhResult>)[] = [
    async () => ({
      code: 1,
      stdout: "",
      stderr: "GraphQL: Name already exists on this account (createRepository)\n",
    }),
    async () => {
      throw new GhError("timeout", "gh repo didn't answer in time");
    },
    async () => ({ code: 0, stdout: "https://github.com/sam/three\n", stderr: "" }),
    // Made, then `git remote add` failed.
    async () => ({ code: 1, stdout: "https://github.com/sam/four\n", stderr: "remote exists" }),
  ];
  const gh: Gh = {
    run(args) {
      calls.push(args.join(" "));
      return (answers[calls.length - 1] as () => Promise<GhResult>)();
    },
  };
  h = await Harness.start({ turns: [] }, { gh });
  const parent = dirname(h.projectDir);
  const create = async (name: string) => {
    const r = await h.ok<{ projectId: string; github: ProjectGitHub }>("project.create", {
      parent,
      name,
      github: { name },
    });
    expect((await project(r.projectId)).kind).toBe("git");
    return r.github;
  };
  const taken = await create("one");
  expect(taken).toMatchObject({ state: "notCreated", url: null });
  expect(taken.problem).toContain("already have a repository named one");
  expect(await create("two")).toMatchObject({ state: "unsure", url: null });
  // This fake adds no remote, so the push after it fails; the repository still counts as made.
  expect(await create("three")).toMatchObject({
    state: "created",
    url: "https://github.com/sam/three",
  });
  const four = await create("four");
  expect(four).toMatchObject({ state: "created", url: "https://github.com/sam/four" });
  expect(four.problem).not.toBeNull();
  expect(calls).toEqual(
    ["one", "two", "three", "four"].map(
      (n) => `repo create ${n} --private --source . --remote origin`,
    ),
  );

  // A name gh would read as an option is refused before anything is made.
  const bad = await h.dispatch("project.create", {
    parent,
    name: "x",
    github: { name: "--public" },
  });
  expect(bad.ok).toBe(false);
  expect(existsSync(join(parent, "x"))).toBe(false);
  expect(calls).toHaveLength(4);
});

it("refuses an existing folder that isn't empty, and names that aren't one folder", async () => {
  h = await Harness.start({ turns: [] });
  const parent = dirname(h.projectDir);
  const refused = async (args: object) => {
    const r = await h.dispatch("project.create", args);
    return r.ok ? null : r.error.data.code;
  };
  // h.projectDir holds notes.txt.
  expect(await refused({ parent, name: "project" })).toBe("INVALID_PARAMS");
  expect(await refused({ parent, name: "../escape" })).toBe("INVALID_PARAMS");
  expect(await refused({ parent: "relative", name: "x" })).toBe("INVALID_PARAMS");
  expect(await refused({ parent: join(parent, "missing"), name: "x" })).toBe("INVALID_PARAMS");
  expect(existsSync(join(parent, "missing"))).toBe(false);

  // An empty folder that's already there is fine.
  mkdirSync(join(parent, "empty"));
  await h.ok("project.create", { parent, name: "empty" });
  writeFileSync(join(parent, "empty", "x.txt"), "x");
  expect(await refused({ parent, name: "empty" })).toBe("INVALID_PARAMS");

  for (const bad of ["a/b", "a\\b", "CON", "nul.txt", "a:b", " lead", "trail.", ".."]) {
    expect(folderNameProblem(bad), bad).not.toBeNull();
  }
  expect(folderNameProblem("my-app.v2")).toBeNull();
});

it("gives a new project's first thread a worktree", async () => {
  h = await Harness.start({ turns: [turn().text("hi").end()] });
  const r = await h.ok<{ projectId: string; path: string }>("project.create", {
    parent: dirname(h.projectDir),
    name: "fresh",
  });
  expect(git(r.path, "log", "--format=%an <%ae> %s")).toBe("Sam <sam@example.invalid> Start fresh");
  expect(await firstThread(r.projectId)).toMatchObject({
    status: "completed",
    checkout: { kind: "worktree", setup: "done" },
    notices: [],
  });
});

it("works in the project folder, and says so, while there's no commit", async () => {
  setIdentity("");
  h = await Harness.start({ turns: [turn().text("hi").end()] });
  const r = await h.ok<{ projectId: string; path: string }>("project.create", {
    parent: dirname(h.projectDir),
    name: "fresh",
  });
  expect((await project(r.projectId)).hasCommit).toBe(false);
  const first = await firstThread(r.projectId);
  expect(first).toMatchObject({ status: "completed", checkout: { kind: "projectFolder" } });
  expect(first.notices).toEqual([expect.stringContaining("no commits yet")]);

  // With a commit, new threads get worktrees again.
  setIdentity("[user]\n\tname = Sam\n\temail = sam@example.invalid\n");
  git(r.path, "commit", "-q", "--allow-empty", "-m", "first");
  // The engine hears of it by itself: the new-thread screen says where a thread will work.
  await until(async () => (await project(r.projectId)).hasCommit);
  expect(await firstThread(r.projectId)).toMatchObject({
    status: "completed",
    checkout: { kind: "worktree" },
    notices: [],
  });
});

it("offers no copy of a repository without commits, and refuses one in plain words", async () => {
  setIdentity("");
  h = await Harness.start(
    { turns: [turn().text("hi").end()] },
    { claude: { turns: [turn().text("hi").end()] } },
  );
  const { projectId, path } = await h.ok<{ projectId: string; path: string }>("project.create", {
    parent: dirname(h.projectDir),
    name: "fresh",
  });
  writeFileSync(join(path, "PLAN.md"), "# Plan\n\n- [ ] P1 Write it\n");
  const query = async <T>(method: string, params: object) => {
    const r = await h.engine.dispatch(principal(), { method, params });
    if (!r.ok) throw new Error(r.error.message);
    return r.result as T;
  };
  const refusal = async (method: CommandName, args: object, expectRev?: number) => {
    const r = await h.dispatch(method, args, expectRev === undefined ? {} : { expectRev });
    return r.ok ? "accepted" : r.error.message;
  };

  const { threadId, taskId, turnId } = await h.newThread(projectId, "hello");
  await until(async () => (await h.turn(threadId, turnId as string)).status === "completed");
  const target = { provider: "claude", model: "fake-opus", permissionMode: "ask" };

  // A hand-off can go on in the folder, not in a copy.
  const p = await query<HandoffPreview>("handoff.preview", { sourceThreadId: threadId, target });
  expect(p).toMatchObject({ sameCheckoutAllowed: true, newWorktreeAllowed: false });
  const handoff = {
    sourceThreadId: threadId,
    previewId: p.previewId,
    sourceTree: p.sourceTree,
    briefing: p.briefing,
    target,
    checkout: "newWorktree",
  };
  const rev = (await h.thread(threadId)).thread.rev;
  expect(await refusal("handoff.start", handoff, rev)).toContain("no commits yet");

  const board = await query<PlanBoard>("plan.read", { projectId, path: "PLAN.md" });
  expect(board.blocked).toContain("needs a commit");
  const items = board.items.map(({ key, digest }) => ({ key, digest }));
  const send = { projectId, path: "PLAN.md", items, binding: target };
  expect(await refusal("plan.dispatch", send)).toBe(board.blocked);

  const based = { kind: "newWorktree", baseRef: "main" };
  expect(await refusal("thread.create", { projectId, binding: target, checkout: based })).toContain(
    "no commits yet",
  );

  // Files a message can mention are the folder's, since the thread works there.
  const found = await query<FileSearchResult>("files.search", { projectId, query: "plan" });
  expect(found.files).toEqual([{ path: "PLAN.md" }]);

  // Another attempt never starts from files the first one may have changed, commit or not.
  const again = async () => {
    const { task } = await h.snapshot<SnapshotOf<"task">>("task", { taskId });
    return refusal("attempt.tryAnother", { sourceThreadId: threadId, binding: target }, task.rev);
  };
  expect(await again()).toContain("before its repository had a commit");
  setIdentity("[user]\n\tname = Sam\n\temail = sam@example.invalid\n");
  git(path, "commit", "-q", "--allow-empty", "-m", "first");
  const next = await h.ok("turn.send", { threadId, input: { text: "more" } });
  await until(async () => (await h.turn(threadId, next.turnId as string)).status === "completed");
  expect(await again()).toContain("before its repository had a commit");
});

it("pushes the first commit, and says so when it couldn't", async () => {
  let remote = "";
  const gh: Gh = {
    async run(_args, { cwd }) {
      git(cwd, "remote", "add", "origin", remote);
      return { code: 0, stdout: "https://github.com/sam/x\n", stderr: "" };
    },
  };
  h = await Harness.start({ turns: [] }, { gh });
  const parent = dirname(h.projectDir);
  const create = (name: string) =>
    h.ok<{ path: string; github: ProjectGitHub }>("project.create", {
      parent,
      name,
      github: { name },
    });

  remote = join(parent, "remote.git");
  git(parent, "init", "-q", "--bare", remote);
  const one = await create("one");
  expect(one.github).toMatchObject({ state: "created", problem: null });
  expect(git(remote, "for-each-ref", "--format=%(objectname)")).toBe(
    git(one.path, "rev-parse", "HEAD"),
  );
  expect(git(one.path, "rev-parse", "@{upstream}")).toBe(git(one.path, "rev-parse", "HEAD"));

  remote = join(parent, "gone.git");
  const two = await create("two");
  expect(two.github.state).toBe("created");
  expect(two.github.problem).toContain("wasn't pushed");

  // No identity, so no commit: the repository is there and empty, and it says that.
  setIdentity("");
  expect((await create("three")).github.problem).toContain("it's empty");
});
