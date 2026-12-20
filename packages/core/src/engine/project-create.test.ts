// project.create (M3.16): a new folder under a chosen parent, optionally a fresh repository, adopted
// as a project. An existing folder is used only when empty, so nothing is adopted by accident.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Project } from "@mythra/protocol";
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
    git: true,
  });
  expect(existsSync(join(parent, "fresh", ".git"))).toBe(true);
  const p = await project(r.projectId);
  expect(p).toMatchObject({ name: "fresh", kind: "git", path: r.path });
  expect(r.path.toLowerCase()).toBe(join(parent, "fresh").toLowerCase());

  // Without Git it's a plain folder.
  const plain = await h.ok<{ projectId: string }>("project.create", { parent, name: "plain" });
  expect((await project(plain.projectId)).kind).toBe("folder");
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
