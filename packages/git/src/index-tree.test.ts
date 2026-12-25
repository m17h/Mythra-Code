// The note a snapshot trusts instead of asking Git which tree an index has: when it's wrong, what the user
// had staged is lost to Undo.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { onceIndexIsFree } from "./index-lock.ts";
import { notedTree, treeOfIndex } from "./index-tree.ts";
import { makeRepo, removeTempDirs, tempDir } from "./test-repo.ts";

afterAll(removeTempDirs);

it("is HEAD's tree while nothing is staged, and gone once anything is", () => {
  const repo = makeRepo();
  // Names of every length up to the padding's, and one that's longer than its field can say.
  for (let n = 1; n <= 9; n++) repo.write(`dir/${"x".repeat(n)}`, `${n}\n`);
  repo.commitAll("init");
  const long = "y".repeat(120);
  const blob = repo.git(["rev-parse", "HEAD:dir/x"]);
  const deep = `${`${long}/`.repeat(35)}z`;
  const noted = () => notedTree(readFileSync(path.join(repo.dir, ".git", "index")), "sha1");
  const worked = () => treeOfIndex(readFileSync(path.join(repo.dir, ".git", "index")), "sha1");
  const tree = repo.git(["rev-parse", "HEAD^{tree}"]);
  expect(noted()).toBe(tree);
  expect(worked()).toBe(tree);

  repo.write("new.txt", "new\n");
  repo.git(["add", "-N", "new.txt"]);
  expect(noted()).toBeNull();
  expect(worked()).toBeNull();
  repo.git(["reset", "-q"]);
  // Every kind of entry, and names that sort another way as a folder ("dir.x" is before "dir/").
  const add = ["dir.x", "dir0", "dir/sub/ä", deep].map((f) => `100644,${blob},${f}`);
  add.push(`100755,${blob},a/b/run`, `120000,${blob},a/c`, `160000,${"1".repeat(40)},lib`);
  repo.git(["update-index", "--add", ...add.flatMap((a) => ["--cacheinfo", a])]);
  expect(noted()).toBeNull();
  const own = worked();
  // Asking Git for the tree makes it note it again, this time with the long name among the entries.
  const staged = repo.git(["write-tree"]);
  expect(staged).not.toBe(tree);
  expect(noted()).toBe(staged);
  expect(own).toBe(staged);
  // A format it doesn't read.
  repo.git(["update-index", "--index-version", "4"]);
  expect(noted()).toBeNull();
  expect(worked()).toBeNull();
});

it("asks Git again only once the lock is gone", async () => {
  const lock = path.join(tempDir(), "index.lock");
  writeFileSync(lock, "");
  setTimeout(() => rmSync(lock), 200);
  const said = `fatal: Unable to create '${lock}': File exists.`;
  let asked = 0;
  const r = await onceIndexIsFree(async () =>
    ++asked === 1 ? { code: 128, stderr: said } : { code: 0, stderr: "" },
  );
  expect([r.code, asked]).toEqual([0, 2]);
});
