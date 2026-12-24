import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearCutWorktree } from "./cut-worktree.ts";
import { isGitError } from "./errors.ts";
import { hiddenWork } from "./hidden-work.ts";
import { createGit, type Git } from "./run.ts";
import { makeRepo, removeTempDirs, type TestRepo, tempDir } from "./test-repo.ts";
import { tipOf } from "./testing/repo-template.ts";
import { createWorktree, listWorktrees, removeWorktree } from "./worktrees.ts";

const git = createGit();
let repo: TestRepo;
let root: string;
let base: string;
// Over MAX_PATH once checked out under the worktree root.
const DEEP = `${"deep-folder-name/".repeat(14)}file.txt`;

beforeAll(() => {
  repo = makeRepo();
  repo.write("a.txt", "a\n");
  repo.write(DEEP, "deep\n");
  base = repo.commitAll("init");
  root = path.join(tempDir(), "wt");
});
afterAll(removeTempDirs);

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

describe("managed worktrees", () => {
  it("creates a worktree on mythra/<slug> at the base, short path, marked as Mythra's", async () => {
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "first", base: "main" });
    expect(wt.branch).toBe("refs/heads/mythra/first");
    expect(wt.base).toBe(base);
    expect(path.basename(wt.path)).toMatch(/^[a-z0-9]{6}$/);
    expect(tipOf(wt.path)).toBe(base);
    // quirk: GIT-010
    expect(path.join(wt.path, DEEP).length).toBeGreaterThan(260);
    expect(readFileSync(path.join(wt.path, DEEP), "utf8")).toBe("deep\n");

    const list = await listWorktrees(git, repo.dir);
    expect(list[0]?.main).toBe(true);
    expect(list.find((e) => e.path === wt.path)?.managed?.id).toBe(wt.id);
    // The marker lives outside the working tree, so it never shows as an untracked file.
    expect(repo.git(["status", "--porcelain"], wt.path)).toBe("");
  });

  // quirk: GIT-008
  it("works on the worktrees of one repository one at a time, whichever checkout asks", async () => {
    let running = 0;
    let most = 0;
    const run: Git["run"] = async (args, o) => {
      if (args[0] !== "worktree") return git.run(args, o);
      most = Math.max(most, ++running);
      return git.run(args, o).finally(() => running--);
    };
    const watched: Git = { run, text: git.text };
    const make = (slug: string, from = repo.dir) =>
      createWorktree(watched, { repo: from, root, slug, base: "main" });
    const [stays, goes] = await Promise.all([make("stays"), make("goes")]);
    await Promise.all([
      make("third", stays.path),
      removeWorktree(watched, { repo: repo.dir, path: goes.path }),
      listWorktrees(watched, stays.path),
    ]);
    expect(most).toBe(1);
  });

  it("runs the setup hook under its deadline and reports failures", async () => {
    const ok = await createWorktree(git, {
      repo: repo.dir,
      root,
      slug: "setup-ok",
      base: "main",
      setup: {
        timeoutMs: 5_000,
        run: async ({ path: p }) => writeFileSync(path.join(p, "ready"), ""),
      },
    });
    expect(ok.setup?.status).toBe("ok");
    expect(existsSync(path.join(ok.path, "ready"))).toBe(true);

    let aborted = false;
    const slow = await createWorktree(git, {
      repo: repo.dir,
      root,
      slug: "setup-slow",
      base: "main",
      setup: {
        timeoutMs: 50,
        run: ({ signal }) =>
          new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => {
              aborted = true;
              resolve();
            }),
          ),
      },
    });
    expect(slow.setup?.status).toBe("timed-out");
    expect(aborted).toBe(true);

    const bad = await createWorktree(git, {
      repo: repo.dir,
      root,
      slug: "setup-bad",
      base: "main",
      setup: { timeoutMs: 5_000, run: () => Promise.reject(new Error("pnpm install failed")) },
    });
    expect(bad.setup).toMatchObject({ status: "failed", error: "pnpm install failed" });
  });

  it("refuses to remove a dirty worktree or one with unmerged commits unless forced", async () => {
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "work", base: "main" });
    writeFileSync(path.join(wt.path, "a.txt"), "changed\n");
    const dirty = await rejection(removeWorktree(git, { repo: repo.dir, path: wt.path }));
    expect(isGitError(dirty, "dirty")).toBe(true);

    repo.git(["commit", "-q", "-am", "agent work"], wt.path);
    const unmerged = await rejection(removeWorktree(git, { repo: repo.dir, path: wt.path }));
    expect(isGitError(unmerged, "unmerged")).toBe(true);
    expect(existsSync(wt.path)).toBe(true);

    const r = await removeWorktree(git, {
      repo: repo.dir,
      path: wt.path,
      force: true,
      deleteBranch: true,
    });
    expect(r.branchDeleted).toBe(true);
    expect(existsSync(wt.path)).toBe(false);
    expect(repo.git(["branch", "--list", "mythra/work"])).toBe("");
  });

  it("removes a clean, merged worktree and keeps its branch unless asked", async () => {
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "clean", base: "main" });
    const r = await removeWorktree(git, { repo: repo.dir, path: wt.path });
    expect(r.branchDeleted).toBe(false);
    expect(existsSync(wt.path)).toBe(false);
    expect(repo.git(["branch", "--list", "mythra/clean"])).toContain("mythra/clean");
  });

  it("keeps a worktree with work a clean status hides, which its branch wouldn't save", async () => {
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "hidden", base: "main" });
    const o = { repo: repo.dir, path: wt.path, deleteBranch: true } as const;
    const remove = () => rejection(removeWorktree(git, { ...o, unmerged: "keepBranch" }));

    // Somebody else's worktree in an ignored folder, as Claude Code makes them.
    repo.write(".git/info/exclude", ".claude\n");
    const theirs = path.join(wt.path, ".claude", "worktrees", "one");
    repo.git(["worktree", "add", "-q", "-b", "theirs", theirs], wt.path);
    expect(repo.git(["status", "--porcelain"], wt.path)).toBe("");
    expect(await hiddenWork(git, wt.path)).toEqual({
      kind: "worktree",
      path: ".claude/worktrees/one",
    });
    expect(await remove()).toBeInstanceOf(Error);
    expect(existsSync(theirs)).toBe(true);
    repo.git(["worktree", "remove", theirs], wt.path);

    // Commits on a detached HEAD, as a rebase or a bisect leaves them.
    repo.git(["checkout", "-q", "--detach"], wt.path);
    writeFileSync(path.join(wt.path, "a.txt"), "loose\n");
    repo.git(["commit", "-q", "-am", "on no branch"], wt.path);
    expect(isGitError(await remove(), "unmerged")).toBe(true);
    expect(existsSync(wt.path)).toBe(true);

    repo.git(["branch", "saved", "HEAD"], wt.path);
    expect(await remove()).toBe(null);
    expect(existsSync(wt.path)).toBe(false);
    expect(repo.git(["show", "saved:a.txt"])).toBe("loose");
  });

  // quirk: GIT-031
  it("removes a junction in a worktree as a link, never the files it leads to", async () => {
    // What sharing an install looks like: the worktree's ignored node_modules is the project's own.
    repo.write(".git/info/exclude", "node_modules\n");
    const installed = repo.write("node_modules/dep/index.js", "1\n");
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "linked", base: "main" });
    symlinkSync(
      path.join(repo.dir, "node_modules"),
      path.join(wt.path, "node_modules"),
      "junction",
    );
    await removeWorktree(git, { repo: repo.dir, path: wt.path });
    expect(existsSync(wt.path)).toBe(false);
    expect(existsSync(installed)).toBe(true);
    const list = await listWorktrees(git, repo.dir);
    expect(list.some((e) => e.path === wt.path)).toBe(false);
  });

  it("never removes a worktree Mythra didn't create, even when forced", async () => {
    const userWt = path.join(tempDir(), "user-wt");
    repo.git(["worktree", "add", "-q", "-b", "user-branch", userWt, "main"]);
    const e = await rejection(removeWorktree(git, { repo: repo.dir, path: userWt, force: true }));
    expect(isGitError(e, "not-owned")).toBe(true);
    expect(existsSync(path.join(userWt, "a.txt"))).toBe(true);
    const main = await rejection(
      removeWorktree(git, { repo: userWt, path: repo.dir, force: true }),
    );
    expect(isGitError(main, "not-owned")).toBe(true);
  });

  // quirk: GIT-009
  it("removes a worktree whose folder was deleted by hand, then re-creates its branch", async () => {
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "gone", base: "main" });
    // quirk: GIT-059
    const link = path.relative(wt.adminDir, path.join(wt.path, ".git")).replaceAll("\\", "/");
    writeFileSync(path.join(wt.adminDir, "gitdir"), `${link}\n`);
    rmSync(wt.path, { recursive: true, force: true });
    const r = await removeWorktree(git, { repo: repo.dir, path: wt.path, deleteBranch: true });
    expect(r.branchDeleted).toBe(true);
    const list = await listWorktrees(git, repo.dir);
    expect(list.some((e) => e.path === wt.path)).toBe(false);
    const again = await createWorktree(git, { repo: repo.dir, root, slug: "gone", base: "main" });
    expect(existsSync(path.join(again.path, "a.txt"))).toBe(true);
  });

  it("keeps a branch that alone holds the work of the task it was forked from", async () => {
    const make = (slug: string, from: string) =>
      createWorktree(git, { repo: repo.dir, root, slug, base: from });
    const parent = await make("parent", "main");
    writeFileSync(path.join(parent.path, "a.txt"), "kept in the parent\n");
    repo.git(["commit", "-q", "-am", "kept"], parent.path);
    const child = await make("child", "mythra/parent");
    const remove = (wt: { path: string }) =>
      removeWorktree(git, {
        repo: repo.dir,
        path: wt.path,
        deleteBranch: true,
        unmerged: "keepBranch",
      });
    expect((await remove(parent)).branchDeleted).toBe(true);
    expect((await remove(child)).branchKept).toContain("1 commit");
    expect(repo.git(["show", "mythra/child:a.txt"])).toBe("kept in the parent");
  });

  // quirk: GIT-009
  it("keeps the user's own worktree whose folder isn't there now", async () => {
    const at = path.join(tempDir(), "on-a-drive");
    repo.git(["worktree", "add", "-q", "-b", "on-a-drive", at, "main"]);
    renameSync(at, `${at}-unplugged`);
    const wt = await createWorktree(git, { repo: repo.dir, root, slug: "drive", base: "main" });
    rmSync(wt.path, { recursive: true, force: true });
    await removeWorktree(git, { repo: repo.dir, path: wt.path, deleteBranch: true });
    renameSync(`${at}-unplugged`, at);
    expect(repo.git(["rev-parse", "--abbrev-ref", "HEAD"], at)).toBe("on-a-drive");
  });

  // quirk: PLATFORM-061
  it.runIf(process.platform === "win32")(
    "leaves a worktree whole when a program still runs in it, so it can be removed later",
    async () => {
      const wt = await createWorktree(git, { repo: repo.dir, root, slug: "busy", base: "main" });
      const inside = path.join(wt.path, "z");
      mkdirSync(inside);
      const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { cwd: inside });
      await once(child, "spawn");
      const o = { repo: repo.dir, path: wt.path, deleteBranch: true };
      const e = await rejection(removeWorktree(git, o));
      expect((e as Error).message).toContain("Close it, then try again");
      expect(repo.git(["status", "--porcelain"], wt.path)).toBe("");
      child.kill();
      await once(child, "exit");
      expect((await removeWorktree(git, o)).branchDeleted).toBe(true);
      expect(existsSync(wt.path)).toBe(false);
    },
  );

  // quirk: GIT-028
  it("clears a worktree whose making was cut short, so it can be made again, but never commits", async () => {
    const o = { repo: repo.dir, root, slug: "cut" };
    await clearCutWorktree(git, o); // Nothing was made yet.
    // Git made it and the engine died before it knew: no marker, half its files. That Git goes on:
    // when first looked at it has the worktree locked, then its index, and the third time it's done.
    const half = path.join(root, "half");
    repo.git(["worktree", "add", "-q", "-b", "mythra/cut", half, "main"]);
    rmSync(path.join(half, "a.txt"));
    repo.git(["worktree", "lock", half]);
    const index = path.join(repo.dir, ".git", "worktrees", "half", "index.lock");
    const looks: boolean[] = [];
    const run: Git["run"] = async (args, at) => {
      const list = args[0] === "worktree" && args[1] === "list";
      if (list && looks.push(existsSync(half)) === 2) {
        writeFileSync(index, "");
        repo.git(["worktree", "unlock", half]);
      } else if (list && looks.length === 3) rmSync(index);
      return git.run(args, at);
    };
    await clearCutWorktree({ run, text: git.text }, o);
    expect(looks).toEqual([true, true, true]);
    expect(existsSync(half)).toBe(false);

    const wt = await createWorktree(git, { ...o, base: "main" });
    writeFileSync(path.join(wt.path, "a.txt"), "changed\n");
    repo.git(["commit", "-q", "-am", "work"], wt.path);
    expect(isGitError(await rejection(clearCutWorktree(git, o)), "unmerged")).toBe(true);
    expect(readFileSync(path.join(wt.path, "a.txt"), "utf8")).toBe("changed\n");
  });

  it("never clears a folder that isn't Mythra's, the project's own included, for having the branch", async () => {
    const o = { repo: repo.dir, root, slug: "elsewhere" };
    const theirs = path.join(tempDir(), "theirs");
    repo.git(["worktree", "add", "-q", "-b", "mythra/elsewhere", theirs, "main"]);
    expect(isGitError(await rejection(clearCutWorktree(git, o)), "not-owned")).toBe(true);
    expect(existsSync(path.join(theirs, "a.txt"))).toBe(true);
    repo.git(["worktree", "remove", theirs]);
    repo.git(["switch", "-q", "mythra/elsewhere"]);
    expect(isGitError(await rejection(clearCutWorktree(git, o)), "not-owned")).toBe(true);
    expect(existsSync(path.join(repo.dir, "a.txt"))).toBe(true);
    repo.git(["switch", "-q", "main"]);
  });
});
