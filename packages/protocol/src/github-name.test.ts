import { expect, it } from "vitest";
import { cloneSource, repoNameProblem, suggestRepoName } from "./github-name.ts";

it("suggests a repository name GitHub takes for any project name", () => {
  const cases: [string, string][] = [
    ["my-app", "my-app"],
    ["My  Cool App", "My-Cool-App"],
    ["Café & Bar (v2.0)", "Cafe-Bar-v2.0"],
    ["snake_case ", "snake_case"],
    // `gh` would read these as options.
    ["--public", "public"],
    ["& - x", "x"],
    ["site.git", "site"],
    ["日本", ""],
    ["..", ""],
  ];
  for (const [name, repo] of cases) {
    expect(suggestRepoName(name), name).toBe(repo);
    if (repo) expect(repoNameProblem(repo), repo).toBeNull();
  }
  expect(repoNameProblem(suggestRepoName("x".repeat(300)))).toBeNull();
});

it("refuses names GitHub or gh would take for something else", () => {
  for (const bad of ["", "--public", "-x", "a b", "me/app", "é", "..", "x.git", "x".repeat(101)]) {
    expect(repoNameProblem(bad), bad).not.toBeNull();
  }
});

it("reads the repository to clone however it's written, and gives Git nothing else", () => {
  const web = { url: "https://github.com/acme/web.git", name: "web" };
  for (const typed of [
    "acme/web",
    " github.com/acme/web/ ",
    "https://github.com/acme/web.git",
    "https://github.com/acme/web/tree/main/src?x=1",
    // A token in a URL would stay in the new repository's config.
    "https://someone:gho_secret@github.com/acme/web",
  ]) {
    expect(cloneSource(typed), typed).toEqual(web);
  }
  expect(cloneSource("git@github.com:acme/web.git")).toEqual({
    url: "git@github.com:acme/web.git",
    name: "web",
  });
  expect(cloneSource("https://me:pw@git.example.com/team/app.git")).toEqual({
    url: "https://git.example.com/team/app.git",
    name: "app",
  });
  for (const typed of [
    "",
    "web",
    "--upload-pack=x",
    "ext::sh -c x",
    "C:\\dev\\web",
    "../web",
    "file:///c/web",
    "acme/..",
    "ssh://-oProxyCommand=x/a",
  ]) {
    expect(cloneSource(typed), typed).toBeNull();
  }
});
