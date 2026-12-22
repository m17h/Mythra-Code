import { expect, it } from "vitest";
import { repoNameProblem, suggestRepoName } from "./github-name.ts";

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
