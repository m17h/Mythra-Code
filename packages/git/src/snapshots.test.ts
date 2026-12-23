import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GitError } from "./errors.ts";
import { ignoredPaths } from "./files.ts";
import { REUSE_FOR_MS } from "./known-pin.ts";
import { readStatus } from "./repo.ts";
import { restoreSnapshot } from "./restore.ts";
import { createGit, type Git } from "./run.ts";
import {
  gcSnapshots,
  listSnapshotRefs,
  pruneSnapshotRefs,
  selectForDeletion,
} from "./snapshot-gc.ts";
import {
  captureSnapshot,
  currentTreeIdentity,
  hashTree,
  loadSnapshot,
  treeIdentity,
} from "./snapshots.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";
import { initRepo } from "./testing/repo-template.ts";

const git = createGit();
afterAll(removeTempDirs);

describe("snapshots", () => {
  it("never changes the user's index, HEAD or staged state", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "one\n");
    repo.write("b.txt", "two\n");
    const head = repo.commitAll("init");
    repo.write("a.txt", "one staged\n");
    repo.git(["add", "a.txt"]);
    repo.write("a.txt", "one staged, then edited\n");
    repo.write("new.txt", "untracked\n");
    const indexFile = path.join(repo.dir, ".git", "index");
    const indexBytes = readFileSync(indexFile);
    const staged = repo.git(["diff", "--cached", "--name-status"]);

    const snap = await captureSnapshot(git, repo.dir, { label: "before turn" });

    expect(readFileSync(indexFile).equals(indexBytes)).toBe(true);
    expect(repo.git(["diff", "--cached", "--name-status"])).toBe(staged);
    expect(repo.git(["rev-parse", "HEAD"])).toBe(head);
    expect(repo.git(["show", `${snap.indexTree}:a.txt`])).toBe("one staged");
    expect(repo.git(["show", `${snap.tree}:a.txt`])).toBe("one staged, then edited");
    expect(snap.head).toBe(head);
    const loaded = await loadSnapshot(git, repo.dir, snap.ref);
    expect(loaded).toMatchObject({
      tree: snap.tree,
      indexTree: snap.indexTree,
      head,
      label: "before turn",
    });
  });

  // quirk: GIT-001
  it("captures a same-size rewrite whose mtime was restored", async () => {
    const repo = makeRepo();
    const file = repo.write("f.txt", "aaaa\n");
    repo.commitAll("init");
    repo.git(["status", "--porcelain"]); // the real index now has fresh stat data for f.txt
    const first = await captureSnapshot(git, repo.dir);
    const { atime, mtime } = statSync(file);
    writeFileSync(file, "bbbb\n");
    utimesSync(file, atime, mtime);
    const second = await captureSnapshot(git, repo.dir);
    expect(second.tree).not.toBe(first.tree);
    expect(repo.git(["show", `${second.tree}:f.txt`])).toBe("bbbb");
  });

  // quirk: GIT-033
  it("goes on when another Git was storing the same new file, and fails at once on anything else", async () => {
    const repo = makeRepo();
    repo.write("new.txt", "new\n");
    let tries = 0;
    const failing = (times: number, stderr: string): Git => ({
      ...git,
      run: async (args, o) => {
        if (args[0] !== "add" || ++tries > times) return git.run(args, o);
        throw new GitError("git-failed", "git add", { args, exitCode: 128, stderr });
      },
    });
    const busy = "error: unable to write file .git/objects/96/8f73f3b3: Permission denied\n";
    const snap = await captureSnapshot(failing(2, busy), repo.dir);
    expect(repo.git(["show", `${snap.tree}:new.txt`])).toBe("new");
    expect(tries).toBe(3);

    tries = 0;
    const broken = "error: bad signature 0x00000000\nfatal: index file corrupt\n";
    await expect(captureSnapshot(failing(9, broken), repo.dir)).rejects.toThrow("git add");
    expect(tries).toBe(1);

    // A file that stays locked: never a snapshot that leaves it out as if it were deleted.
    const locked = `error: open("new.txt"): Permission denied\nerror: unable to index file 'new.txt'\n`;
    const skips: Git["run"] = async (args, o) =>
      args[0] === "add"
        ? { code: 1, stdout: Buffer.from(""), stderr: locked, truncated: false }
        : git.run(args, o);
    await expect(captureSnapshot({ ...git, run: skips }, repo.dir)).rejects.toThrow("new.txt");
  });

  // quirk: PLATFORM-060
  it("leaves out only what Git can never hold, so one such file doesn't cost every snapshot", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    // An agent ran `git init` in a folder of its own, and `> nul` in a Unix shell.
    const inner = path.join(repo.dir, "inner");
    mkdirSync(inner);
    initRepo(inner, { commit: false });
    if (process.platform === "win32") writeFileSync(`\\\\?\\${path.join(repo.dir, "nul")}`, "out");
    const before = await captureSnapshot(git, repo.dir);
    expect(before.tree).toBe(repo.git(["rev-parse", "HEAD^{tree}"]));
    repo.write("z.txt", "z\n");
    const snap = await captureSnapshot(git, repo.dir);
    expect(repo.git(["ls-tree", "--name-only", snap.tree]).split("\n")).toEqual(["a.txt", "z.txt"]);
    // Nothing a commit could hold, so it's no change that would keep a worktree or stop a Land.
    expect((await readStatus(git, repo.dir)).map((e) => e.path)).toEqual(["inner/", "z.txt"]);
  });

  // quirk: GIT-024
  it("keeps what a sparse checkout leaves out, takes along what's new outside it, and restores both", async () => {
    const repo = makeRepo();
    repo.write("a/1.txt", "1\n");
    repo.write("b/2.txt", "2\n");
    repo.commitAll("init");
    repo.git(["sparse-checkout", "set", "a"]);
    expect(existsSync(path.join(repo.dir, "b", "2.txt"))).toBe(false);
    repo.write("b/new.txt", "made outside\n");
    repo.write("a/1.txt", "edited\n");
    const snap = await captureSnapshot(git, repo.dir);
    const files = repo.git(["ls-tree", "-r", "--name-only", snap.tree]).split("\n");
    expect(files).toEqual(["a/1.txt", "b/2.txt", "b/new.txt"]);
    expect(repo.git(["show", `${snap.tree}:a/1.txt`])).toBe("edited");

    const root = path.join(tempDir(), "wt");
    const wt = await restoreSnapshot(git, { repo: repo.dir, snapshot: snap, root, slug: "sparse" });
    const status = repo.git(["status", "--porcelain"], wt.path).split("\n");
    expect(status.filter((l) => l.includes("2.txt"))).toEqual([]);
    expect(status.some((l) => l.includes("a/1.txt"))).toBe(true);
    expect(readFileSync(path.join(wt.path, "b", "new.txt"), "utf8")).toBe("made outside\n");
  });

  // quirk: GIT-011
  it("includes untracked files, leaves ignored ones out and untouched", async () => {
    const repo = makeRepo();
    repo.write(".gitignore", "*.log\nbuild/\n");
    repo.commitAll("init");
    repo.write("notes/new.txt", "keep me\n");
    repo.write("notes/debug.log", "secret\n");
    repo.write("notes/build/out.bin", "artifact\n");
    const snap = await captureSnapshot(git, repo.dir);
    const files = repo.git(["ls-tree", "-r", "--name-only", snap.tree]).split("\n");
    expect(files).toEqual([".gitignore", "notes/new.txt"]);
    expect(repo.read("notes/debug.log")).toBe("secret\n");
    expect(repo.read("notes/build/out.bin")).toBe("artifact\n");
  });

  // quirk: GIT-024
  it("gives identical trees for an unchanged CRLF file under autocrlf=true", async () => {
    const repo = makeRepo();
    repo.git(["config", "core.autocrlf", "true"]);
    repo.write("win.txt", "line one\r\nline two\r\n");
    repo.commitAll("init");
    const a = await captureSnapshot(git, repo.dir);
    const b = await captureSnapshot(git, repo.dir);
    expect(b.tree).toBe(a.tree);
    expect(a.tree).toBe(repo.git(["rev-parse", "HEAD^{tree}"]));
  });

  it("restores into a new worktree, verified by content, with staged and untracked state", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "base\n");
    repo.write("b.txt", "base b\n");
    repo.commitAll("init");
    repo.write("a.txt", "staged\n");
    repo.git(["add", "a.txt"]);
    repo.write("b.txt", "unstaged\n");
    repo.write("u.txt", "untracked\n");
    const snap = await captureSnapshot(git, repo.dir);

    const wt = await restoreSnapshot(git, {
      repo: repo.dir,
      snapshot: snap,
      root: path.join(tempDir(), "wt"),
      slug: "restored",
    });
    const read = (f: string) => readFileSync(path.join(wt.path, f), "utf8");
    expect([read("a.txt"), read("b.txt"), read("u.txt")]).toEqual([
      "staged\n",
      "unstaged\n",
      "untracked\n",
    ]);
    const status = repo.git(["status", "--porcelain"], wt.path).split("\n").sort();
    expect(status).toEqual([" M b.txt", "?? u.txt", "M  a.txt"]);
    expect(treeIdentity(snap)).toBe(await currentTreeIdentity(git, wt.path));
  });

  it("keeps the staged state reachable from its ref, so the user's git gc can't drop it", async () => {
    const repo = makeRepo();
    const reachable = async () => {
      const s = await captureSnapshot(git, repo.dir);
      expect(repo.git(["rev-list", "--objects", s.ref])).toContain(s.indexTree);
      return s;
    };
    repo.write("a.txt", "one\n");
    repo.git(["add", "a.txt"]);
    repo.write("a.txt", "one, edited\n");
    expect((await reachable()).head).toBeNull(); // before the first commit
    repo.commitAll("init");
    repo.write("a.txt", "two\n");
    await reachable(); // nothing staged: HEAD's tree
    repo.git(["add", "a.txt"]);
    await reachable(); // everything staged: the snapshot's own tree
    repo.write("a.txt", "three\n");
    await reachable(); // staged, then edited: in neither
  });

  // What an index with nothing staged came to is remembered (clean-index.ts).
  it("sees what's staged when HEAD moves under an index that stays the same", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "one\n");
    const first = repo.commitAll("init");
    repo.write("a.txt", "two\n");
    repo.commitAll("second");
    const clean = await captureSnapshot(git, repo.dir);
    expect(clean.indexTree).toBe(clean.tree);
    repo.git(["reset", "-q", "--soft", first]);
    const moved = await captureSnapshot(git, repo.dir);
    expect(moved).toMatchObject({ head: first, indexTree: clean.tree, tree: clean.tree });
  });

  // quirk: GIT-030
  it("hashes the files again and again without growing the repository", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    const objects = () => readdirSync(path.join(repo.dir, ".git/objects"), { recursive: true });
    const before = objects();
    const first = await hashTree(git, repo.dir);
    repo.write("a.txt", "b\n");
    repo.write("new.txt", "untracked\n");
    const edited = await hashTree(git, repo.dir);
    expect(edited).not.toBe(first);
    expect(objects()).toEqual(before);
    // The same id a snapshot gives, which is what a check's result is bound to.
    expect((await captureSnapshot(git, repo.dir)).tree).toBe(edited);
  });

  // quirk: GIT-029
  it("tells an ignored path from one that counts, tracked files included", async () => {
    const repo = makeRepo();
    repo.write(".gitignore", "*.log\nbuild/\n");
    repo.write("kept.log", "tracked anyway\n");
    repo.git(["add", "-f", "kept.log"]);
    repo.commitAll("init");
    repo.write("build/out [1].bin", "x");
    const paths = ["build", "build/out [1].bin", "gone.log", "kept.log", "a b.txt", ".gitignore"];
    expect([...(await ignoredPaths(git, repo.dir, paths))]).toEqual(paths.slice(0, 3));
    expect((await ignoredPaths(git, repo.dir, ["a b.txt"])).size).toBe(0);
  });
});

describe("snapshot ref garbage collection", () => {
  const ref = (n: number, ageMs: number) => ({
    ref: `r${n}`,
    commit: "c",
    createdAt: 1_000_000 - ageMs,
  });

  it("deletes past the count and age budgets, never pinned refs", () => {
    const refs = [ref(1, 0), ref(2, 10), ref(3, 20), ref(4, 30), ref(5, 500)];
    const doomed = selectForDeletion(refs, {
      maxCount: 3,
      maxAgeMs: 100,
      keep: ["r1"],
      now: 1_000_000,
    });
    expect(doomed.map((r) => r.ref)).toEqual(["r5"]);
    const tight = selectForDeletion(refs, {
      maxCount: 2,
      maxAgeMs: 100,
      keep: ["r5"],
      now: 1_000_000,
    });
    expect(tight.map((r) => r.ref)).toEqual(["r3", "r4"]);
  });

  it("shares a ref between equal states, but only a recent one of the same owner that's still there", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    const pin = (scope: string) => captureSnapshot(git, repo.dir, { scope, reuse: true });
    const first = await pin("me.turnStart");
    expect(await pin("me.turnEnd")).toEqual(first);
    // Another engine's garbage collection knows nothing of this one's needs.
    expect((await pin("other.turnStart")).ref).toMatch(/\/other\.turnStart\//);

    repo.write("a.txt", "edited\n");
    const edited = await pin("me.turnEnd");
    expect(edited.tree).not.toBe(first.tree);

    // Near the age at which garbage collection may take it, or gone already.
    const now = vi.spyOn(Date, "now").mockReturnValue(edited.createdAt + REUSE_FOR_MS + 1);
    const later = await pin("me.turnEnd");
    now.mockRestore();
    expect(later).toMatchObject({ tree: edited.tree });
    expect(later.ref).not.toBe(edited.ref);
    vi.spyOn(Date, "now").mockReturnValue(later.createdAt);
    repo.git(["update-ref", "-d", later.ref]);
    const again = await pin("me.turnEnd");
    vi.restoreAllMocks();
    expect(again.ref).not.toBe(later.ref);
    expect(repo.git(["rev-parse", again.ref])).toBe(again.commit);
  });

  it("removes old refs from the repository in one transaction", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    const s1 = await captureSnapshot(git, repo.dir, { scope: "attempt-1" });
    const s2 = await captureSnapshot(git, repo.dir, { scope: "attempt-1" });
    const s3 = await captureSnapshot(git, repo.dir, { scope: "attempt-1" });
    const r = await gcSnapshots(git, repo.dir, {
      maxCount: 1,
      maxAgeMs: 3_600_000,
      keep: [s1.ref],
    });
    expect(r.deleted).toHaveLength(1);
    const left = (await listSnapshotRefs(git, repo.dir, "attempt-1")).map((x) => x.ref);
    expect(left).toContain(s1.ref);
    expect(left).toHaveLength(2);
    expect([s2.ref, s3.ref]).toContain(r.deleted[0]);
  });

  it("clears an old unowned scope, but never the only ref that holds a needed tree", async () => {
    const repo = makeRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("init");
    const s = await captureSnapshot(git, repo.dir, { scope: "checks" });
    const copy = `${s.ref}-copy`;
    repo.git(["update-ref", copy, s.commit]);
    const prune = (keepTrees: string[], now: number) =>
      pruneSnapshotRefs(git, repo.dir, {
        scopePrefix: "me.",
        keepTrees: new Set(keepTrees),
        minAgeMs: 0,
        max: 10,
        unowned: { scopes: ["checks"], minAgeMs: 60_000 },
        now,
      });
    expect((await prune([], s.createdAt)).deleted).toEqual([]);
    expect((await prune([s.tree], s.createdAt + 120_000)).deleted).toHaveLength(1);
    expect((await prune([s.tree], s.createdAt + 120_000)).deleted).toEqual([]);
    expect((await prune([], s.createdAt + 120_000)).deleted).toHaveLength(1);
  });
});
