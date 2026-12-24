// The user's own uncommitted changes while Land moves their branch, on temporary repositories. The bug each
// test guards against is an edit lost, or changed without a word: which changes are in the way is found
// before anything moves, a commit takes those and nothing else, and a stash leaves the list only once every
// file is back, from any point a crash can leave it at.
import { rmSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fastForwardCheckout } from "./land.ts";
import { ownChanges } from "./own-changes.ts";
import { applyOwnCommit, makeOwnCommit } from "./own-commit.ts";
import { createGit, type Git } from "./run.ts";
import { makeStash, putBack, setAside } from "./set-aside.ts";
import { dropStash, storeStash } from "./stash-list.ts";
import { removeTempDirs, repoLike, type TestRepo } from "./test-repo.ts";

const git = createGit();
afterAll(removeTempDirs);

const LINES = ["one", "two", "three", "four", "five", "six", "seven"];
const lines = (at: number, text: string) => `${LINES.with(at, text).join("\n")}\n`;

/** main, and a `feat` commit that changes the first line of a.txt, adds new.txt, .env and dir/x. */
const ahead = repoLike((repo) => {
  repo.write("a.txt", lines(0, "one"));
  repo.write("b.txt", "b\n");
  repo.write("gone.txt", "gone\n");
  repo.write(".gitignore", ".env\n");
  const main = repo.commitAll("base");
  repo.write("a.txt", lines(0, "ONE"));
  repo.write("new.txt", "from the attempt\n");
  repo.write("dir/x.txt", "x\n");
  repo.write(".env", "A=1\n");
  repo.git(["add", "-f", ".env"]);
  rmSync(path.join(repo.dir, "gone.txt"));
  const feat = repo.commitAll("feat");
  repo.git(["reset", "-q", "--hard", main]);
  return { main, feat };
});
const repoAhead = () => {
  const { repo, built } = ahead();
  return { repo, ...built };
};

const forward = (repo: TestRepo, from: string, to: string) =>
  fastForwardCheckout(git, { cwd: repo.dir, from, to, message: "land" });
const status = (repo: TestRepo) => repo.git(["status", "--porcelain", "--untracked-files=all"]);
const stashes = (repo: TestRepo) =>
  repo.git(["stash", "list", "--format=%H"]).split("\n").filter(Boolean);

it("finds what the move would touch, ignored files too, and leaves out what it wouldn't", async () => {
  const { repo, main, feat } = repoAhead();
  repo.write("a.txt", lines(6, "SEVEN"));
  repo.write("b.txt", "mine\n");
  repo.write("new.txt", "mine\n");
  repo.write("dir", "a file where a folder goes\n");
  repo.write(".env", "SECRET=1\n");
  // Deleted on both sides.
  rmSync(path.join(repo.dir, "gone.txt"));
  const before = status(repo);
  expect(await ownChanges(git, repo.dir, { head: main, to: feat })).toEqual({
    inTheWay: [
      { path: ".env", kind: "ignored" },
      { path: "a.txt", kind: "edited" },
      { path: "dir", kind: "untracked" },
      { path: "new.txt", kind: "untracked" },
    ],
    others: ["b.txt", "gone.txt"],
    stuck: null,
  });
  expect(status(repo)).toBe(before);
});

it("commits only the files it's told to, and what else was staged stays staged", async () => {
  const { repo, main } = repoAhead();
  repo.write("a.txt", "half\n");
  repo.write("b.txt", "mine\n");
  repo.git(["add", "a.txt", "b.txt"]);
  repo.write("a.txt", "mine\n");
  const made = await makeOwnCommit(git, repo.dir, {
    head: main,
    paths: ["a.txt"],
    message: "Mine",
  });
  if (!made) throw new Error("nothing to commit");
  expect(made.files).toEqual(["a.txt"]);
  await applyOwnCommit(git, repo.dir, made);
  expect(repo.git(["show", "--format=%s", "--name-only", "HEAD"])).toBe("Mine\n\na.txt");
  expect(repo.git(["show", "HEAD:a.txt"])).toBe("mine");
  expect(status(repo)).toBe("M  b.txt");
});

describe("set aside", () => {
  /** Set aside, with one edit staged, a deleted file and an untracked one. */
  async function away(edit: (repo: TestRepo) => void = () => {}) {
    const x = repoAhead();
    const { repo, main } = x;
    repo.write("a.txt", lines(6, "staged"));
    repo.git(["add", "a.txt"]);
    repo.write("a.txt", lines(6, "SEVEN"));
    repo.write("mine.txt", "untracked\n");
    edit(repo);
    const before = status(repo);
    const paths = ["a.txt", "mine.txt", "new.txt"];
    const made = await makeStash(git, repo.dir, { head: main, paths, name: "Mythra: test" });
    if (!made) throw new Error("nothing to set aside");
    return { ...x, before, made, stash: made.stash };
  }

  it("goes on Git's own list, lets the move through, and comes back staged as it was", async () => {
    const { repo, main, feat, before, stash } = await away();
    await setAside(git, repo.dir, stash);
    expect(status(repo)).toBe("");
    expect(repo.git(["stash", "list", "--format=%gs"])).toBe("Mythra: test");
    await forward(repo, main, feat);
    expect(await putBack(git, repo.dir, stash)).toEqual({ as: "back" });
    expect(repo.read("a.txt")).toBe(lines(0, "ONE").replace("seven", "SEVEN"));
    expect(repo.git(["show", ":a.txt"])).toBe(lines(0, "ONE").replace("seven", "staged").trim());
    expect(status(repo)).toBe(before);
    expect(stashes(repo)).toEqual([]);
  });

  it("stays on the list when it no longer fits; asked again, both versions are marked and it still stays", async () => {
    const { repo, main, feat, stash } = await away((r) => r.write("new.txt", "mine\n"));
    await setAside(git, repo.dir, stash);
    await forward(repo, main, feat);
    expect(await putBack(git, repo.dir, stash)).toEqual({ as: "conflict", files: ["new.txt"] });
    expect(status(repo)).toBe("");
    // An edit made since is never written over.
    repo.write("new.txt", "newer\n");
    const again = () => putBack(git, repo.dir, stash, { marks: true });
    expect(await again()).toEqual({ as: "changed", files: ["new.txt"] });
    expect(repo.read("new.txt")).toBe("newer\n");
    repo.git(["checkout", "--", "new.txt"]);
    expect(await again()).toEqual({ as: "marked", files: ["new.txt"] });
    expect(repo.read("new.txt")).toMatch(/<{7}[\s\S]*from the attempt\n={7}\nmine\n>{7}/);
    expect(repo.read("a.txt")).toContain("SEVEN");
    expect(repo.read("mine.txt")).toBe("untracked\n");
    expect(stashes(repo)).toEqual([stash]);
    // What the stash has is enough for Git alone.
    repo.git(["checkout", "-q", "-f", main]);
    for (const f of ["mine.txt", "new.txt"]) rmSync(path.join(repo.dir, f), { force: true });
    repo.git(["stash", "apply", "-q"]);
    expect(repo.read("new.txt")).toBe("mine\n");
    expect(repo.read("a.txt")).toBe(lines(6, "SEVEN"));
  });

  it("refuses over an edit made after the stash was, with every file as it was", async () => {
    const { repo, stash } = await away();
    repo.write("a.txt", "newer\n");
    const before = repo.git(["ls-files", "-s"]);
    await expect(setAside(git, repo.dir, stash)).rejects.toMatchObject({ code: "dirty" });
    expect(repo.read("a.txt")).toBe("newer\n");
    expect(repo.read("mine.txt")).toBe("untracked\n");
    expect(repo.git(["ls-files", "-s"])).toBe(before);
  });

  /** Runs `job` with a Git that stops for good before the `n`th command that starts with `step`. */
  async function cutBefore(step: string, n: number, job: (g: Git) => Promise<unknown>) {
    let left = n;
    let dead = false;
    const run: Git["run"] = (args, o) => {
      const own = !o.env?.GIT_INDEX_FILE && args.join(" ").startsWith(step);
      if (own && --left === 0) dead = true;
      return dead ? Promise.reject(new Error("the engine died")) : git.run(args, o);
    };
    const text: Git["text"] = async (args, o) =>
      (await run(args, o)).stdout.toString("utf8").replace(/\n$/, "");
    await expect(job({ run, text })).rejects.toThrow("the engine died");
  }

  it("comes back whole after a crash while it goes, while it comes back, and before it's off the list", async () => {
    const { repo, stash } = await away();
    const disk = () => [repo.read("a.txt"), repo.read("mine.txt"), status(repo)];
    const was = disk();
    // The index is set for the move, and no file has moved.
    await cutBefore("read-tree", 1, (g) => setAside(g, repo.dir, stash));
    expect(await putBack(git, repo.dir, stash)).toEqual({ as: "back" });
    expect(disk()).toEqual(was);
    // The files are back, and what was staged isn't.
    await setAside(git, repo.dir, stash);
    await cutBefore("update-index -z --index-info", 1, (g) => putBack(g, repo.dir, stash));
    expect(stashes(repo)).toEqual([stash]);
    await cutBefore("stash drop", 1, (g) => putBack(g, repo.dir, stash));
    expect(disk()).toEqual(was);
    expect(await putBack(git, repo.dir, stash)).toEqual({ as: "back" });
    expect(disk()).toEqual(was);
    expect(stashes(repo)).toEqual([]);
  });

  it("never takes another stash off the list, though the list moves under it", async () => {
    const { repo, main } = repoAhead();
    const make = async (text: string) => {
      repo.write("a.txt", `${text}\n`);
      const o = { head: main, paths: ["a.txt"], name: text };
      return (await makeStash(git, repo.dir, o))?.stash ?? "";
    };
    const [mine, theirs] = [await make("mine"), await make("theirs")];
    await storeStash(git, repo.dir, mine);
    let moved = false;
    const run: Git["run"] = async (args, o) => {
      if (args[1] === "drop" && !moved) {
        moved = true;
        await storeStash(git, repo.dir, theirs);
      }
      return git.run(args, o);
    };
    await dropStash({ ...git, run }, repo.dir, mine);
    expect(stashes(repo)).toEqual([theirs]);
    expect(repo.git(["stash", "list", "--format=%gs"])).toBe("theirs");
  });
});
