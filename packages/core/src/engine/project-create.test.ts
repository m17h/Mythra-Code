// project.create (M3.16, decisions/0017): a new folder under a chosen parent, always a fresh Git
// repository and optionally a private one on GitHub (a scripted `gh`, never the real one), adopted as
// a project. An existing folder is used only when empty, so nothing is adopted by accident.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Gh, GhError, type GhResult } from "@mythra/git";
import type { Project, ProjectGitHub } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { folderNameProblem } from "./handlers/project-folder.ts";
import { Harness } from "./testing/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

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
  expect(await create("three")).toEqual({
    state: "created",
    url: "https://github.com/sam/three",
    problem: null,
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
