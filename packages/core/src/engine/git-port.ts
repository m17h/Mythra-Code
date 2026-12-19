// The GitPort over @mythra/git: real paths for lease identity, worktrees, snapshots and diffs.
import {
  captureSnapshot,
  captureTrees,
  createGit,
  createWorktree,
  diffTrees,
  filePatch,
  type Git,
  isGitError,
  locateRepo,
  resolveRealPath,
  restoreSnapshot,
} from "@mythra/git";
import type { GitPort } from "./ports.ts";

export function createGitPort(git: Git = createGit()): GitPort {
  return {
    realPath: (p) => resolveRealPath(p),
    async probe(p) {
      try {
        const loc = await locateRepo(git, p);
        return { kind: "git", root: await resolveRealPath(loc.root) };
      } catch (err) {
        if (isGitError(err) && err.code === "not-a-repo") {
          return { kind: "folder", root: await resolveRealPath(p) };
        }
        throw err;
      }
    },
    async createWorktree(o) {
      const wt = await createWorktree(git, o);
      return {
        path: wt.path,
        branch: wt.branch.replace(/^refs\/heads\//, ""),
        baseCommit: wt.base,
      };
    },
    async forkWorktree(o) {
      const snap = await captureSnapshot(git, o.from, { scope: "delegation" });
      const wt = await restoreSnapshot(git, {
        repo: o.repo,
        snapshot: snap,
        root: o.root,
        slug: o.slug,
      });
      return {
        path: wt.path,
        branch: wt.branch.replace(/^refs\/heads\//, ""),
        baseCommit: wt.base,
        snapshotRef: snap.ref,
      };
    },
    async snapshot(p, scope) {
      const s = await captureSnapshot(git, p, { scope });
      return { head: s.head, tree: s.tree };
    },
    async liveTree(p) {
      return (await captureTrees(git, await locateRepo(git, p))).tree;
    },
    diff: (p, from, to) => diffTrees(git, p, from, to, { untrackedIn: null }),
    filePatch: (p, from, to, file, contextLines) =>
      filePatch(git, p, from, to, file, { contextLines }),
  };
}
