// project.create (M3.16, decisions/0017): a new folder under a chosen parent, always a fresh Git
// repository with a first commit, adopted as a project; and where its threads work. An existing folder
// is used only when empty, so nothing is adopted by accident. Its private repository on GitHub is
// tested with the sign-in that makes it (apps/engine, features/github.test.ts).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Project } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folderNameProblem } from "./handlers/project-folder.ts";
import { Harness, until } from "./testing/harness.ts";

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
  const first = await firstThread(r.projectId);
  expect(first).toMatchObject({ status: "completed", checkout: { kind: "projectFolder" } });
  expect(first.notices).toEqual([expect.stringContaining("no commits yet")]);

  // With a commit, new threads get worktrees again.
  setIdentity("[user]\n\tname = Sam\n\temail = sam@example.invalid\n");
  git(r.path, "commit", "-q", "--allow-empty", "-m", "first");
  expect(await firstThread(r.projectId)).toMatchObject({
    status: "completed",
    checkout: { kind: "worktree" },
    notices: [],
  });
});
