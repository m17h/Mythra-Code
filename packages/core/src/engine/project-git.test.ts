// Every project is a Git repository, and what a thread starts from (H3), through the engine with real
// folders and a local bare remote: a plain folder becomes one when it's added, one that was a project
// before is asked about, and a thread starts from its branch's newest commit without moving the user's.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { git } from "@mythra/git/testing";
import type {
  CommandName,
  Project,
  ProjectGitSetup,
  ProjectGitState,
  Task,
} from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tooBroad } from "./project-git.ts";
import { Harness, principal, until } from "./testing/harness.ts";

const HI = { turns: [turn().text("hi").end()] };
let h: Harness;
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mythra-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, "xdg"));
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Sam\n\temail = sam@example.invalid\n");
});
afterEach(async () => {
  await h?.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

interface Added {
  projectId: string;
  setup?: ProjectGitSetup;
  wholeRepository?: string;
}

const doc = async <T>(table: string, id: string) =>
  JSON.parse(
    (await h.engine.store.get<{ doc: string }>(`SELECT doc FROM ${table} WHERE id = ?`, [id]))
      ?.doc ?? "null",
  ) as T;
const project = (id: string) => doc<Project>("projects", id);
const refusal = async (method: CommandName, args: object) => {
  const r = await h.dispatch(method, args);
  return r.ok ? null : r.error;
};
const gitState = async (projectId: string) => {
  const r = await h.engine.dispatch(principal(), {
    method: "project.gitState",
    params: { projectId },
  });
  if (!r.ok) throw new Error(r.error.message);
  return r.result as ProjectGitState;
};

/** Starts a thread as the new-thread screen does, and waits for its folder and first turn. */
async function started(projectId: string, baseRef?: string) {
  const checkout = { kind: "newWorktree", ...(baseRef ? { baseRef } : {}) };
  const t = await h.newThread(projectId, "hello", checkout);
  await until(async () => (await h.turn(t.threadId, t.turnId as string)).status === "completed");
  const s = await h.thread(t.threadId);
  const notices = s.items.flatMap((i) => (i.type === "notice" ? [i.text] : []));
  return { checkout: s.checkout, notices, task: await doc<Task>("tasks", t.taskId) };
}

it("makes an added folder a repository, says what it left out, and gives threads a worktree", async () => {
  h = await Harness.start(HI, { setsUpGit: true });
  writeFileSync(join(h.projectDir, ".env"), "PASSWORD=x\n");
  const added = await h.ok<Added>("project.add", { path: h.projectDir });
  expect(added.setup).toMatchObject({
    initialized: true,
    committed: true,
    files: 2,
    leftOut: [{ path: ".env", reason: "secret" }],
    problem: null,
  });
  expect(await project(added.projectId)).toMatchObject({ kind: "git", hasCommit: true });
  expect(git(h.projectDir, "log", "--format=%an %D")).toBe("Sam HEAD -> main");
  const t = await started(added.projectId);
  expect(t).toMatchObject({ checkout: { kind: "worktree" }, notices: [] });
  expect(existsSync(join(t.checkout?.path ?? "", "notes.txt"))).toBe(true);
  expect(t.task.baseBranch).toBe("main");

  // A folder inside it is the same project: the whole repository.
  mkdirSync(join(h.projectDir, "docs"));
  const inside = await h.ok<Added>("project.add", { path: join(h.projectDir, "docs") });
  expect(inside.projectId).toBe(added.projectId);
  expect(inside.wholeRepository).toBe((await project(added.projectId)).path);
});

it("doesn't make a repository of a drive or the home folder", () => {
  const code = join(homedir(), "code", "app");
  for (const broad of [parse(homedir()).root, dirname(homedir()), homedir()]) {
    expect(tooBroad(broad), broad).toBe(true);
  }
  expect(tooBroad(join(homedir(), "Documents"))).toBe(true);
  expect(tooBroad(code)).toBe(false);
});

it("asks before it changes a folder that was a project already, and not while something works there", async () => {
  h = await Harness.start(HI);
  const { projectId } = await h.ok<Added>("project.add", { path: h.projectDir });
  expect((await project(projectId)).kind).toBe("folder");
  await h.engine.halt();
  // The engine after the update: neither its start nor adding the folder again changes it.
  await h.boot({ setsUpGit: true });
  expect((await h.ok<Added>("project.add", { path: h.projectDir })).setup).toBeUndefined();
  expect(existsSync(join(h.projectDir, ".git"))).toBe(false);

  const open = h.holdOpens();
  const { threadId, turnId } = await h.newThread(projectId, "hello");
  await until(async () => (await h.turn(threadId, turnId as string)).status !== "queued");
  expect((await refusal("project.setUpGit", { projectId }))?.data.code).toBe("LEASE_BUSY");
  open();
  await until(async () => (await h.turn(threadId, turnId as string)).status === "completed");
  const { setup } = await h.ok<Added>("project.setUpGit", { projectId });
  expect(setup).toMatchObject({ initialized: true, committed: true, problem: null });
  expect(await project(projectId)).toMatchObject({ kind: "git", hasCommit: true });
  // Its lease is free again.
  expect(await started(projectId)).toMatchObject({ checkout: { kind: "worktree" } });
});

it("notices by itself when a project's folder becomes a repository", async () => {
  h = await Harness.start(HI);
  const { projectId } = await h.ok<Added>("project.add", { path: h.projectDir });
  git(h.projectDir, "init", "-q", "-b", "main");
  await until(async () => (await project(projectId)).kind === "git");
  git(h.projectDir, "commit", "-q", "--allow-empty", "-m", "first");
  await until(async () => (await project(projectId)).hasCommit);
});

it("starts from the remote's newest commit or says why not, and commits what the user has open", async () => {
  h = await Harness.start(HI, { git: true });
  const dir = h.projectDir;
  const bare = join(dirname(dir), "origin.git");
  git(dir, "clone", "-q", "--bare", dir, bare);
  git(dir, "remote", "add", "origin", bare);
  const base = git(dir, "rev-parse", "HEAD");
  const tree = git(dir, "rev-parse", "HEAD^{tree}");
  const theirs = git(bare, "commit-tree", tree, "-p", base, "-m", "theirs");
  git(bare, "update-ref", "refs/heads/main", theirs);
  git(dir, "branch", "release");
  writeFileSync(join(dir, "README.md"), "being edited\n");
  const projectId = await h.project();

  expect(await gitState(projectId)).toMatchObject({
    current: "main",
    uncommitted: { count: 1, files: ["README.md"] },
  });
  const newest = await started(projectId);
  expect(newest.checkout?.baseCommit).toBe(theirs);
  expect(newest.notices).toEqual([
    "Started from origin/main, which has 1 commit your main doesn't have yet.",
  ]);
  // The user's branch and files stay as they were.
  expect(git(dir, "rev-parse", "main")).toBe(base);
  expect(git(dir, "status", "--porcelain")).toBe("M README.md");

  // Another branch than the one checked out.
  const other = await started(projectId, "release");
  expect(other).toMatchObject({ checkout: { baseCommit: base }, task: { baseBranch: "release" } });

  const args = { projectId, message: "Save my work" };
  expect(
    (await refusal("project.commitChanges", { ...args, branch: "release" }))?.message,
  ).toContain("isn't on release");
  const mine = await h.ok("project.commitChanges", { ...args, branch: "main" });
  expect(git(dir, "log", "-1", "--format=%H %s")).toBe(`${mine.commit} Save my work`);
  expect((await gitState(projectId)).uncommitted?.count).toBe(0);
  // Both have commits of their own now.
  const parted = await started(projectId, "main");
  expect(parted.checkout?.baseCommit).toBe(mine.commit);
  expect(parted.notices).toEqual([expect.stringContaining("each have commits the other doesn't")]);
});
