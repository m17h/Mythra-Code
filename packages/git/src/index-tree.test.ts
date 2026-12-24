// The note a snapshot trusts instead of asking Git which tree an index has: when it's wrong, what the user
// had staged is lost to Undo.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { onceIndexIsFree } from "./index-lock.ts";
import { notedTree } from "./index-tree.ts";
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
  const tree = repo.git(["rev-parse", "HEAD^{tree}"]);
  expect(noted()).toBe(tree);

  repo.write("new.txt", "new\n");
  repo.git(["add", "-N", "new.txt"]);
  expect(noted()).toBeNull();
  repo.git(["reset", "-q"]);
  repo.git(["update-index", "--add", "--cacheinfo", `100644,${blob},${deep}`]);
  expect(noted()).toBeNull();
  // Asking Git for the tree makes it note it again, this time with the long name among the entries.
  const staged = repo.git(["write-tree"]);
  expect(staged).not.toBe(tree);
  expect(noted()).toBe(staged);
  // A format it doesn't read.
  repo.git(["update-index", "--index-version", "4"]);
  expect(noted()).toBeNull();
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
