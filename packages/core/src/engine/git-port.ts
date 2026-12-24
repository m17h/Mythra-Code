// The GitPort over @mythra/git: real paths for lease identity, worktrees, snapshots and diffs.
import { existsSync } from "node:fs";
import {
  applyTreeChanges,
  branchTip,
  callOffOperation,
  captureSnapshot,
  captureTrees,
  clearCutWorktree,
  commitChanges,
  commitFirstFiles,
  createGit,
  createWorktree,
  diffTrees,
  filePatch,
  filePatches,
  fillIdentity,
  finishKeep,
  folderBytes,
  freeBytes,
  type Git,
  GitError,
  hashTree,
  hasIdentity,
  ignoredPaths,
  isGitError,
  keepTree,
  latestOf,
  listFiles,
  locateHead,
  locateRepo,
  makeFirstCommit,
  operationUnderWay,
  pruneSnapshotRefs,
  readBranches,
  readCommit,
  readHead,
  readNested,
  readStatus,
  removeStaleLock,
  removeWorktree,
  resolveRealPath,
  restorePaths,
  restoreSnapshot,
  returnOperation,
  saveOperation,
  shortBranch,
  snapshotBytes,
  stagedPaths,
  syncIndexToKept,
  treeChanges,
  unfinishedWork,
} from "@mythra/git";
import type { GitPort } from "./ports.ts";

/** Nobody waits for the disk budget's count, so it may go on for a while; a removal's may not. */
const MEASURE = { maxEntries: 5_000_000, deadlineMs: 5 * 60_000 };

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
    async init(p) {
      // quirk: GIT-019
      await git.run(["init", "-q", "--template=", "-b", "main"], { cwd: p });
    },
    hasIdentity: (p) => hasIdentity(git, p),
    fillIdentity: (p, who) => fillIdentity(git, p, who),
    async firstCommit(p, message) {
      await makeFirstCommit(git, p, message);
    },
    firstFiles: (p, o) => commitFirstFiles(git, p, o),
    branches: (p) => readBranches(git, p),
    currentBranch: async (p) => shortBranch((await locateHead(git, p)).branch),
    branchTip: (p, branch) => branchTip(git, p, branch),
    latest: (p, branch, o) => latestOf(git, p, branch, o),
    commitChanges: (p, o) => commitChanges(git, p, o),
    changedFiles: async (p) => (await readStatus(git, p)).map((e) => e.path),
    headCommit: (p) => readHead(git, p),
    gitFolder: async (p) => (await locateRepo(git, p)).commonDir,
    async createWorktree(o) {
      const wt = await createWorktree(git, o);
      return {
        path: wt.path,
        branch: wt.branch.replace(/^refs\/heads\//, ""),
        baseCommit: wt.base,
      };
    },
    clearCutWorktree: (o) => clearCutWorktree(git, o),
    async forkWorktree(o) {
      const snap = await captureSnapshot(git, o.from, { scope: o.scope ?? "delegation" });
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
    async restoreWorktree(o) {
      // restoreSnapshot reads only head, tree and indexTree; a null index leaves changes unstaged.
      const loc = await locateRepo(git, o.repo);
      const wt = await restoreSnapshot(git, {
        repo: o.repo,
        root: o.root,
        slug: o.slug,
        snapshot: {
          objectFormat: loc.objectFormat,
          head: o.head,
          indexTree: null,
          tree: o.tree,
          id: "handoff",
          ref: "",
          commit: "",
          createdAt: 0,
          label: null,
        },
      });
      return {
        path: wt.path,
        branch: wt.branch.replace(/^refs\/heads\//, ""),
        baseCommit: wt.base,
      };
    },
    async snapshot(p, scope, o = {}) {
      const nested = o.nested === true;
      const s = await captureSnapshot(git, p, { scope, reuse: true, nested });
      const inside = s.nested?.length ? { nested: await readNested(git, p, s.nested) } : {};
      return { head: s.head, tree: s.tree, ...inside };
    },
    removeLock: (repo, lock) => removeStaleLock(git, repo, lock),
    listFiles: (p, o) => listFiles(git, p, o),
    async liveTree(p) {
      return (await captureTrees(git, await locateHead(git, p))).tree;
    },
    hashTree: (p) => hashTree(git, p),
    ignoredPaths: (p, files) => ignoredPaths(git, p, files),
    diff: (p, from, to) => diffTrees(git, p, from, to, { untrackedIn: null }),
    filePatch: (p, from, to, file, contextLines, oldFile) =>
      filePatch(git, p, from, to, file, { contextLines, oldPath: oldFile ?? null }),
    filePatches: (p, from, to, files) => filePatches(git, p, from, to, files),
    commitInfo: (p, commit) => readCommit(git, p, commit),
    async pruneSnapshots(repo, o) {
      return { deleted: (await pruneSnapshotRefs(git, repo, o)).deleted.length };
    },
    unfinished: (p) => unfinishedWork(git, p),
    operation: (p) => operationUnderWay(git, p),
    saveOperation: (p) => saveOperation(git, p),
    callOff: (p, operation) => callOffOperation(git, p, operation),
    returnOperation: (p, object) => returnOperation(git, p, object),
    applyChanges: (p, o) => applyTreeChanges(git, p, o),
    treeChanges: (p, from, to) => treeChanges(git, p, from, to),
    stagedPaths: (p) => stagedPaths(git, p),
    async restorePaths(p, o) {
      const r = await restorePaths(git, p, o);
      return { tree: r.tree, changed: r.changes.length };
    },
    async keep(o) {
      const kept = await keepTree(git, {
        cwd: o.path,
        tree: o.tree,
        expectedHead: o.expectedHead,
        message: o.message,
      });
      return { ...kept, branch: kept.branch?.replace(/^refs\/heads\//, "") ?? null };
    },
    syncIndex: (o) => syncIndexToKept(git, o.path, o.parent, o.commit),
    finishKeep: (p, o) => finishKeep(git, p, o),
    uncommitted: async (p) => (await readStatus(git, p)).length,
    folderBytes: (p, signal) => folderBytes(p, { ...MEASURE, signal }),
    snapshotBytes: (repo, scopePrefix, signal) => snapshotBytes(git, repo, { scopePrefix, signal }),
    freeBytes,
    async removeWorktree(o) {
      // Refused early (and again, inside removal) so a dirty worktree isn't walked for nothing.
      if (!o.discardUncommitted && existsSync(o.path)) {
        if ((await readStatus(git, o.path)).length > 0) {
          throw new GitError("dirty", `Worktree has uncommitted changes: ${o.path}`);
        }
      }
      const size = await folderBytes(o.path);
      const r = await removeWorktree(git, {
        repo: o.repo,
        path: o.path,
        force: o.discardUncommitted,
        deleteBranch: true,
        unmerged: "keepBranch",
        ...(o.mergedInto === undefined ? {} : { mergedInto: o.mergedInto }),
      });
      const name = r.branch.replace(/^refs\/heads\//, "");
      return {
        freedBytes: size.bytes,
        branch: {
          name,
          deleted: r.branchDeleted,
          ...(r.branchKept === undefined ? {} : { keptReason: r.branchKept }),
        },
      };
    },
  };
}
