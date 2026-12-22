// One file as a commit has it, and a commit that changes only that file (Plans' tick, product.md
// §2.23). Both work on Git's objects: no working tree, index or ref is read or changed, so what the
// user has uncommitted can neither get in nor get lost. Bytes go in and out as they are stored; line
// ending and other filters apply only when a folder is updated to the commit.
import { GitError } from "./errors.ts";
import { treeWithEntries } from "./keep.ts";
import { commitTree } from "./land.ts";
import type { Git } from "./run.ts";

export interface CommittedFile {
  /** `100644`, or `100755` when it's executable. */
  mode: string;
  /** The blob's id: the same for the same content. */
  oid: string;
  bytes: Buffer;
}

/** The file at `path` (from the repository's top, `/`-separated) in `commit`; null without one. */
export async function readCommittedFile(
  git: Git,
  cwd: string,
  o: { commit: string; path: string; maxBytes: number },
): Promise<CommittedFile | null> {
  const listed = await git.text(["ls-tree", "-z", "-l", "--full-tree", o.commit, "--", o.path], {
    cwd,
  });
  // `<mode> blob <id> <size>\t<path>`; a folder, link (120000) or submodule isn't a file.
  const m = /^(100\d{3}) blob ([0-9a-f]+) +(\d+)\t/.exec(listed);
  if (!m?.[1] || !m[2]) return null;
  if (Number(m[3]) > o.maxBytes) {
    throw new GitError("output-too-large", `${o.path} is over ${o.maxBytes} bytes`);
  }
  const blob = await git.run(["cat-file", "blob", m[2]], { cwd });
  return { mode: m[1], oid: m[2], bytes: blob.stdout };
}

/** A commit on `parent` whose only change is `path`'s content. Moves no branch. */
export async function commitFile(
  git: Git,
  cwd: string,
  o: { parent: string; path: string; mode: string; bytes: Uint8Array; message: string },
): Promise<string> {
  const oid = await git.text(["hash-object", "-w", "--stdin"], { cwd, input: o.bytes });
  const tree = await treeWithEntries(git, cwd, o.parent, [`${o.mode} ${oid}\t${o.path}`]);
  return commitTree(git, cwd, { tree, parents: [o.parent], message: o.message });
}
