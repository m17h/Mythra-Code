// What a project and a new thread start from (H3), on real repositories and a local bare remote: the
// first commit of a folder's own files, "Commit them first", the branches, and the newest commit of one.
import { existsSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { branchTip, readBranches } from "./branches.ts";
import { commitChanges } from "./commit-changes.ts";
import { commitFirstFiles } from "./first-files.ts";
import { latestOf } from "./latest.ts";
import { looksSecret } from "./left-out.ts";
import { createGit } from "./run.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";
import { initRepo } from "./testing/repo-template.ts";

const git = createGit();
const who = { name: "Someone", email: "someone@example.invalid" };
afterAll(removeTempDirs);

/** Not in one piece, so that scanners don't take this file for one that holds a key. */
const TOKEN = `ghp${"_"}${"a1B2".repeat(9)}`;

describe("what a commit nobody reviewed leaves out", () => {
  it("knows a secret by its name, and an example file from one", () => {
    const secret = [
      ".env",
      "api/.env.production",
      "prod.env",
      "certs/server.PEM",
      "id_ed25519",
      ".aws/config",
      "credentials.json",
      "secrets.prod.yaml",
      "service-account-3.json",
      "infra/terraform.tfstate",
    ];
    const fine = [
      ".env.example",
      "secrets.sample.json",
      "id_rsa.pub",
      "src/credentials.ts",
      "src/env.ts",
      "docs/secrets.md",
      "keyboard.json",
    ];
    expect(secret.filter((f) => !looksSecret(f))).toEqual([]);
    expect(fine.filter(looksSecret)).toEqual([]);
  });

  // quirk: GIT-044
  it("keeps secrets, large files and repositories out of the first commit, and says which", async () => {
    const repo = makeRepo();
    repo.write("src/app.ts", "export {};\n");
    repo.write("node_modules/dep/index.js", "x\n");
    repo.write(".env", "PASSWORD=x\n");
    repo.write("id_rsa", "x\n");
    repo.write("odd [1].txt", `token: ${TOKEN}\n`);
    truncateSync(repo.write("video.bin", ""), 51 * 1024 * 1024);
    mkdirSync(path.join(repo.dir, "inner"));
    writeFileSync(path.join(repo.dir, "inner", "a.txt"), "a\n");
    initRepo(path.join(repo.dir, "inner"));
    // Staged by the user, once: that's no reason to commit it unseen.
    repo.git(["add", "id_rsa"]);

    const first = await commitFirstFiles(git, repo.dir, { message: "Start", who });
    expect(first).toMatchObject({ files: 2, wroteIgnore: true });
    const out = Object.fromEntries(first.leftOut.map((l) => [l.path, l.reason]));
    expect(out).toEqual({
      ".env": "secret",
      id_rsa: "secret",
      "odd [1].txt": "secret",
      "video.bin": "large",
      inner: "repository",
    });
    expect(repo.git(["ls-tree", "-r", "--name-only", "HEAD"]).split("\n")).toEqual([
      ".gitignore",
      "src/app.ts",
    ]);
    expect(repo.git(["log", "-1", "--format=%an"])).toBe("Someone");
    // Still in the folder, and no later commit takes them by accident.
    expect(existsSync(path.join(repo.dir, "id_rsa"))).toBe(true);
    expect(repo.git(["status", "--porcelain"])).toBe("");
  });

  it("leaves the user's .gitignore as it is, and commits nothing when there's far too much", async () => {
    const repo = makeRepo();
    repo.write(".gitignore", "big/\n");
    repo.write("a.txt", "a\n");
    const o = { message: "Start", who };
    const none = await commitFirstFiles(git, repo.dir, { ...o, limits: { files: 1, bytes: 1e9 } });
    expect(none.commit).toBeNull();
    const first = await commitFirstFiles(git, repo.dir, o);
    expect(first).toMatchObject({ files: 2, leftOut: [], wroteIgnore: false });
    expect(repo.read(".gitignore")).toBe("big/\n");
  });

  // quirk: GIT-046
  it("'Commit them first' takes every change but a new secret, on the branch the user saw", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "one\n");
    repo.write("gone.txt", "x\n");
    const head = repo.commitAll("base");
    repo.write("a.txt", "two\n");
    repo.git(["rm", "-q", "gone.txt"]);
    repo.write("new.txt", "new\n");
    repo.write(".env", "PASSWORD=x\n");

    const o = { message: "Save my work", who };
    await expect(commitChanges(git, repo.dir, { ...o, branch: "other" })).rejects.toMatchObject({
      code: "head-moved",
    });
    const mergeHead = path.join(repo.dir, ".git", "MERGE_HEAD");
    writeFileSync(mergeHead, `${head}\n`);
    await expect(commitChanges(git, repo.dir, { ...o, branch: "main" })).rejects.toThrow("a merge");
    expect(repo.git(["rev-parse", "HEAD"])).toBe(head);
    rmSync(mergeHead);

    const done = await commitChanges(git, repo.dir, { ...o, branch: "main" });
    expect(done).toMatchObject({ files: 3, leftOut: [{ path: ".env", reason: "secret" }] });
    expect(repo.git(["show", "--name-status", "--format=%s", "HEAD"]).split("\n")).toEqual([
      "Save my work",
      "",
      "M\ta.txt",
      "D\tgone.txt",
      "A\tnew.txt",
    ]);
    expect(repo.git(["status", "--porcelain"])).toBe("?? .env");
    await expect(commitChanges(git, repo.dir, { ...o, branch: "main" })).rejects.toThrow(
      "nothing to commit",
    );
  });
});

describe("the branch new work starts from", () => {
  it("lists the user's branches, not Mythra's, with the one checked out and the default", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    const base = repo.commitAll("base");
    for (const b of ["feature/x", "mythra/task-1"]) repo.git(["branch", b]);
    repo.git(["checkout", "-q", "feature/x"]);
    const read = await readBranches(git, repo.dir);
    expect(read).toMatchObject({ current: "feature/x", fallback: "main" });
    expect(read.branches.sort()).toEqual(["feature/x", "main"]);
    expect(await branchTip(git, repo.dir, "main")).toBe(base);
    // A revision isn't a branch.
    expect(await branchTip(git, repo.dir, "main~0")).toBeNull();
  });

  // quirk: GIT-045
  it("is the remote's when that's ahead, and the local one when they diverged or it can't be asked", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    const base = repo.commitAll("base");
    const bare = path.join(tempDir(), "origin.git");
    repo.git(["clone", "-q", "--bare", repo.dir, bare]);
    repo.git(["remote", "add", "origin", bare]);
    const latest = () => latestOf(git, repo.dir, "main", { timeoutMs: 30_000 });
    expect(await latest()).toEqual({ from: "local", commit: base });

    // Someone else's commit, only on the remote.
    const tree = repo.git(["rev-parse", "HEAD^{tree}"]);
    const theirs = repo.git(["commit-tree", tree, "-p", base, "-m", "theirs"], bare);
    repo.git(["update-ref", "refs/heads/main", theirs], bare);
    const upstream = { remote: "origin", branch: "main" };
    repo.write("a.txt", "being edited\n");
    expect(await latest()).toEqual({ from: "remote", commit: theirs, upstream, ahead: 1 });
    // The user's own branch and files stay where they were.
    expect(readFileSync(path.join(repo.dir, ".git", "refs", "heads", "main"), "utf8")).toContain(
      base,
    );
    expect(repo.read("a.txt")).toBe("being edited\n");

    const mine = repo.commitAll("mine");
    expect(await latest()).toEqual({ from: "diverged", commit: mine, upstream });
    repo.git(["remote", "set-url", "origin", path.join(bare, "gone")]);
    expect(await latest()).toEqual({ from: "unreached", commit: mine, upstream, why: "failed" });
    await expect(latestOf(git, repo.dir, "nope", { timeoutMs: 1000 })).rejects.toMatchObject({
      code: "not-found",
    });
  });
});
