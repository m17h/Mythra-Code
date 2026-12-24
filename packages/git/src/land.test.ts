// Git safety tests for Land (M4.8) on temporary repositories and a local bare remote.
import { appendFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isGitError } from "./errors.ts";
import { createGh, createPullRequest, ghStatus } from "./gh.ts";
import { commitTree, fastForwardCheckout, planLand, undoCutMove } from "./land.ts";
import { mergedInto } from "./merged.ts";
import { fetchBranch, pushBranch, remoteBranchTip } from "./remote.ts";
import { createGit, type Git } from "./run.ts";
import { pruneSnapshotRefs } from "./snapshot-gc.ts";
import { makeRepo, removeTempDirs, repoLike, type TestRepo, tempDir } from "./test-repo.ts";
import { tipOf } from "./testing/repo-template.ts";
import { createWorktree, removeWorktree } from "./worktrees.ts";

const git = createGit();
afterAll(removeTempDirs);

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

/** Everything a land could change: every ref, HEAD, the index and the files. */
function state(repo: TestRepo, dir = repo.dir) {
  return {
    refs: repo.git(["for-each-ref", "--format=%(refname) %(objectname)"], dir),
    head: tipOf(dir),
    index: repo.git(["ls-files", "-s"], dir),
    status: repo.git(["status", "--porcelain", "--untracked-files=all"], dir),
    file: repo.read("f.txt"),
  };
}

/** main and a `feat` branch from one base; `feat` changes line 2 of f.txt, and main as given. */
const history = (mainLine: string | null, featLine: string) => (repo: TestRepo) => {
  repo.write("f.txt", "a\nb\nc\n");
  repo.commitAll("base");
  repo.git(["branch", "feat"]);
  if (mainLine !== null) {
    repo.write("f.txt", `a\n${mainLine}\nc\n`);
    repo.commitAll("main");
  }
  repo.git(["checkout", "-q", "feat"]);
  repo.write("f.txt", `a\n${featLine}\nc\n`);
  repo.write("g.txt", "new\n");
  const feat = repo.commitAll("feat");
  repo.git(["checkout", "-q", "main"]);
  return feat;
};
const onlyFeat = repoLike(history(null, "from feat"));
const both = repoLike(history("from main", "from feat"));
function forked(like: typeof onlyFeat) {
  const { repo, built: feat } = like();
  return { repo, feat };
}

describe("land", () => {
  it("a conflict is found before anything changes, and nothing does", async () => {
    const { repo } = forked(both);
    repo.write("local.txt", "uncommitted\n");
    const before = state(repo);
    const plan = await planLand(git, repo.dir, { target: "main", source: "feat" });
    expect(plan).toMatchObject({ kind: "merge", tree: null, conflicts: ["f.txt"] });
    expect(state(repo)).toEqual(before);
  });

  // quirk: GIT-057
  it("a conflict over where a folder went stops it too, though no file has one", async () => {
    const repo = makeRepo();
    const [a, b] = ["a\n1\n2\n3\n4\n", "b\n5\n6\n7\n8\n"];
    repo.write("z/a", a);
    repo.write("z/b", b);
    repo.commitAll("base");
    repo.git(["branch", "feat"]);
    repo.write("z/c", "new\n");
    repo.commitAll("one more in the folder");
    repo.git(["checkout", "-q", "feat"]);
    rmSync(path.join(repo.dir, "z"), { recursive: true });
    repo.write("x/a", a);
    repo.write("y/b", b);
    repo.commitAll("the folder split in two");
    const plan = await planLand(git, repo.dir, { target: "main", source: "feat" });
    expect(plan).toMatchObject({ kind: "merge", tree: null, conflicts: ["z"] });
  });

  it("a clean merge is a commit of the merged tree on both tips", async () => {
    const { repo, feat } = forked(onlyFeat);
    repo.write("h.txt", "main only\n");
    const main = repo.commitAll("main");
    const plan = await planLand(git, repo.dir, { target: "main", source: "feat" });
    expect(plan).toMatchObject({ kind: "merge", behind: 1, ahead: 1, conflicts: [] });
    const merge = await commitTree(git, repo.dir, {
      tree: plan.tree ?? "",
      parents: [main, feat],
      message: "Merge feat",
    });
    expect(repo.git(["show", "-s", "--format=%P", merge])).toBe(`${main} ${feat}`);
    expect(repo.git(["show", `${merge}:h.txt`])).toBe("main only");
    expect(repo.git(["show", `${merge}:f.txt`])).toBe("a\nfrom feat\nc");
  });

  it("fast-forwards a checked-out branch, keeping unrelated edits and refusing over others", async () => {
    const { repo, feat } = forked(onlyFeat);
    const main = tipOf(repo.dir, "main");
    repo.write("f.txt", "a\nmine, unsaved\nc\n");
    const before = state(repo);
    const refused = await rejection(
      fastForwardCheckout(git, { cwd: repo.dir, from: main, to: feat, message: "land" }),
    );
    expect(isGitError(refused, "dirty")).toBe(true);
    expect(state(repo)).toEqual(before);

    repo.git(["checkout", "--", "f.txt"]);
    repo.write("notes.txt", "kept\n");
    await fastForwardCheckout(git, { cwd: repo.dir, from: main, to: feat, message: "land" });
    expect(tipOf(repo.dir, "main")).toBe(feat);
    expect(repo.read("f.txt")).toBe("a\nfrom feat\nc\n");
    expect(repo.read("notes.txt")).toBe("kept\n");
    expect(repo.git(["status", "--porcelain"])).toBe("?? notes.txt");
  });

  // quirk: GIT-058
  it("a move Git stops in the middle of leaves every file as it was, and isn't called the user's changes", async () => {
    const { repo, feat } = forked(onlyFeat);
    repo.write("notes.txt", "the user's\n");
    const before = state(repo);
    // `f.txt` is written, then `g.txt` can't be: Git LFS without the file does the same.
    repo.write(".git/info/attributes", "g.txt filter=broken\n");
    const config = path.join(repo.dir, ".git", "config");
    appendFileSync(config, '[filter "broken"]\n\tsmudge = false\n\trequired = true\n');
    const from = tipOf(repo.dir, "main");
    const move = fastForwardCheckout(git, { cwd: repo.dir, from, to: feat, message: "land" });
    expect(await rejection(move)).toMatchObject({ code: "git-failed" });
    expect(state(repo)).toEqual(before);
  });

  // quirk: GIT-032
  it("a move cut short is undone once, after the Git still at it, and never over later edits", async () => {
    const { repo, feat } = forked(onlyFeat);
    const from = tipOf(repo.dir, "main");
    repo.write("staged.txt", "the user's\n");
    repo.git(["add", "staged.txt"]);
    const before = state(repo);
    // The engine dies with the files moved and the branch not.
    const dies: Git = {
      ...git,
      run: (args, o) =>
        args.includes("--stdin") ? Promise.reject(new Error("died")) : git.run(args, o),
    };
    const cut = () => fastForwardCheckout(dies, { cwd: repo.dir, from, to: feat, message: "land" });
    await expect(cut()).rejects.toThrow("died");
    expect(repo.read("f.txt")).toBe("a\nfrom feat\nc\n");

    // quirk: PLATFORM-038
    // It's the age of the checkout, which can take longer than the wait.
    const lock = repo.write(".git/index.lock", "");
    const since = new Date(Date.now() - 60_000);
    utimesSync(lock, since, since);
    setTimeout(() => rmSync(lock), 100);
    expect(await undoCutMove(git, repo.dir)).toBe(true);
    expect(state(repo)).toEqual(before);
    expect(await undoCutMove(git, repo.dir)).toBe(false);

    await expect(cut()).rejects.toThrow("died");
    repo.write("f.txt", "edited since\n");
    expect(isGitError(await rejection(undoCutMove(git, repo.dir)), "dirty")).toBe(true);
    expect(repo.read("f.txt")).toBe("edited since\n");
    expect(await undoCutMove(git, repo.dir)).toBe(false);
  });
});

// quirk: PLATFORM-062
it("another Git command that has the index is waited for, and never reported as the user's changes", async () => {
  const { repo, feat } = forked(onlyFeat);
  const from = tipOf(repo.dir, "main");
  const lock = repo.write(".git/index.lock", "");
  const move = (indexBusyMs?: number) =>
    fastForwardCheckout(git, { cwd: repo.dir, from, to: feat, message: "land", indexBusyMs });
  expect(isGitError(await rejection(move(0)), "index-locked")).toBe(true);
  expect(repo.read("f.txt")).toBe("a\nb\nc\n");
  setTimeout(() => rmSync(lock), 100);
  await move();
  expect(repo.read("f.txt")).toBe("a\nfrom feat\nc\n");
  expect(repo.git(["status", "--porcelain"])).toBe("");
});

// quirk: PLATFORM-062
it("a file that was only touched is no local change, though another Git had the index just before", async () => {
  const { repo, feat } = forked(onlyFeat);
  const from = tipOf(repo.dir, "main");
  utimesSync(path.join(repo.dir, "f.txt"), new Date(0), new Date(0));
  let raced = false;
  const racing: Git = {
    ...git,
    run: async (args, o) => {
      if (args[0] !== "update-index" || raced) return git.run(args, o);
      raced = true;
      const lock = repo.write(".git/index.lock", "");
      return git.run(args, o).finally(() => rmSync(lock));
    },
  };
  await fastForwardCheckout(racing, { cwd: repo.dir, from, to: feat, message: "land" });
  expect(repo.read("f.txt")).toBe("a\nfrom feat\nc\n");
});

describe("merged branches", () => {
  it("counts squash and rebase merges as merged, and cleanup removes them; other work stays", async () => {
    const { repo, feat } = forked(onlyFeat);
    const root = path.join(tempDir(), "wt");
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "sq", base: "main" });
    // Work on the worktree's branch: two commits.
    writeFileSync(path.join(wt.path, "w.txt"), "one\n");
    repo.git(["add", "-A"], wt.path);
    repo.git(["commit", "-q", "-m", "w1"], wt.path);
    writeFileSync(path.join(wt.path, "w.txt"), "one\ntwo\n");
    repo.git(["commit", "-q", "-am", "w2"], wt.path);
    const tip = tipOf(wt.path);

    expect(await mergedInto(git, repo.dir, { tip, target: "main" })).toBeNull();
    const refused = await rejection(
      removeWorktree(git, { repo: repo.dir, path: wt.path, deleteBranch: true }),
    );
    expect(isGitError(refused, "unmerged")).toBe(true);

    // Rebase-merged: the same patches, new commits (on another parent, so never the same ids).
    repo.git(["checkout", "-q", "-b", "rebased", feat]);
    repo.git(["cherry-pick", "main..mythra/sq"]);
    expect(await mergedInto(git, repo.dir, { tip, target: "rebased" })).toBe("rebased");

    // Squash-merged after main moved on: one new commit, as GitHub's "Squash and merge" makes.
    repo.git(["checkout", "-q", "main"]);
    repo.git(["merge", "-q", "--no-edit", feat]);
    repo.git(["merge", "-q", "--squash", "mythra/sq"]);
    repo.git(["commit", "-q", "-m", "Squashed"]);
    expect(await mergedInto(git, repo.dir, { tip, target: "main" })).toBe("squashed");
    const removed = await removeWorktree(git, {
      repo: repo.dir,
      path: wt.path,
      deleteBranch: true,
      mergedInto: "refs/heads/main",
    });
    expect(removed.branchDeleted).toBe(true);
  });

  it("a branch with a change the target lacks isn't merged", async () => {
    const { repo, feat } = forked(onlyFeat);
    repo.git(["merge", "-q", "--squash", "feat"]);
    repo.git(["commit", "-q", "-m", "Squashed"]);
    expect(await mergedInto(git, repo.dir, { tip: feat, target: "main" })).not.toBeNull();
    repo.git(["checkout", "-q", "feat"]);
    repo.write("later.txt", "after the squash\n");
    const later = repo.commitAll("later");
    expect(await mergedInto(git, repo.dir, { tip: later, target: "main" })).toBeNull();
  });

  it("a branch whose merge commit holds a change of its own isn't rebased away", async () => {
    const { repo } = forked(both);
    // `main` gets the same patch; the branch then merges main and changes one more file while at it.
    repo.git(["checkout", "-q", "-b", "other", "main"]);
    repo.write("o.txt", "o\n");
    repo.commitAll("other");
    repo.git(["checkout", "-q", "main"]);
    repo.write("m.txt", "m\n");
    repo.commitAll("main moves on");
    repo.git(["checkout", "-q", "other"]);
    repo.git(["merge", "-q", "--no-commit", "main"]);
    repo.write("only-here.txt", "in the merge\n");
    const tip = repo.commitAll("merge");
    repo.git(["checkout", "-q", "main"]);
    repo.git(["cherry-pick", "other^1"]);
    expect(await mergedInto(git, repo.dir, { tip, target: "main" })).toBeNull();
  });
});

describe("push", () => {
  it("pushes once with an exact lease; a second push expecting no branch is refused", async () => {
    const { repo, feat } = forked(onlyFeat);
    const bare = path.join(tempDir(), "remote.git");
    repo.git(["init", "-q", "--bare", bare]);
    repo.git(["remote", "add", "origin", bare]);
    const target = { remote: "origin", branch: "mythra/x" };
    expect(await remoteBranchTip(git, repo.dir, target)).toBeNull();
    expect(await pushBranch(git, repo.dir, { ...target, commit: feat, expected: null })).toBe(
      "pushed",
    );
    expect(await remoteBranchTip(git, repo.dir, target)).toBe(feat);
    // Someone else's push in between: the lease refuses, nothing is overwritten.
    const main = tipOf(repo.dir, "main");
    expect(await pushBranch(git, repo.dir, { ...target, commit: main, expected: null })).toBe(
      "rejected",
    );
    expect(await remoteBranchTip(git, repo.dir, target)).toBe(feat);

    // quirk: GIT-016
    expect(await fetchBranch(git, repo.dir, target)).toBe(feat);
    expect(await fetchBranch(git, repo.dir, { remote: "origin", branch: "none" })).toBeNull();
    expect(repo.git(["for-each-ref", "refs/mythra"])).toBe("");
    const nowhere = fetchBranch(git, repo.dir, { remote: "no-such-remote", branch: "main" });
    await expect(nowhere).rejects.toThrow();
    // What a fetch left when the engine was ended goes with old snapshots; one under way stays.
    const at = (ms: number) => `refs/mythra/fetch/${ms.toString(36)}-abcdef`;
    const [old, fresh] = [at(Date.now() - 2 * 60 * 60_000), at(Date.now())];
    for (const ref of [old, fresh]) repo.git(["update-ref", ref, feat]);
    const o = { scopePrefix: "hst_ME.", keepTrees: new Set<string>(), minAgeMs: 0, max: 9 };
    expect((await pruneSnapshotRefs(git, repo.dir, o)).deleted).toEqual([old]);
  });
});

describe("gh", () => {
  // quirk: GIT-026
  it("reports a missing or signed-out gh, and reuses a pull request gh says already exists", async () => {
    const dir = tempDir();
    const fake = path.join(dir, "gh.mjs");
    writeFileSync(
      fake,
      `const a = process.argv.slice(2).join(" ");
if (a.startsWith("auth status")) {
  process.stderr.write("You are not logged into any GitHub hosts. To log in, run: gh auth login\\n");
  process.exit(1);
}
if (a.startsWith("pr create")) {
  const body = (await import("node:fs")).readFileSync(0, "utf8");
  if (body.length !== 40_000 || process.env.GIT_DIR) process.exit(3);
  process.stderr.write('a pull request for branch "mythra/x" into branch "main" already exists:\\nhttps://github.com/acme/web/pull/7\\n');
  process.exit(1);
}
process.exit(2);
`,
    );
    const env = { ...process.env, GIT_DIR: "elsewhere" };
    const gh = createGh({ command: [process.execPath, fake], env });
    expect(await ghStatus(gh, dir, "github.com")).toMatchObject({ state: "signedOut" });
    const missing = createGh({ command: [path.join(dir, "no-such-gh")] });
    expect(await ghStatus(missing, dir, "github.com")).toMatchObject({ state: "missing" });
    const gone = path.join(dir, "gone");
    expect(await ghStatus(gh, gone, "github.com")).toMatchObject({ state: "error" });
    const repo = { host: "github.com", owner: "acme", name: "web" };
    const pr = await createPullRequest(gh, dir, {
      repo,
      head: "mythra/x",
      base: "main",
      title: "t",
      body: "x".repeat(40_000), // More than Windows takes as an argument.
    });
    expect(pr).toEqual({
      number: 7,
      url: "https://github.com/acme/web/pull/7",
      state: "OPEN",
      existed: true,
    });
  });
});
