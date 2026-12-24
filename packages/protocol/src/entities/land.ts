// Land (decisions/0010, product.md §2.10, protocol.md §6 "Land"): one button on a kept attempt's
// Receipt. "Merge into my branch" merges the attempt's branch into the branch checked out in the
// project folder; "Push and open a pull request" pushes it and opens one on GitHub. The preview is
// `LandPreview` (receipts.ts); the thread carries the latest Land as `Thread.land`.
import { z } from "zod";
import { Count, GitOid, Iso } from "../primitives.ts";
import { MergeMethod } from "./github.ts";

export const LandMode = z.enum(["merge", "pr"]);
export type LandMode = z.infer<typeof LandMode>;

/**
 * `checking`: the project's checks run against what will land. `landing`: merging, or pushing and
 * opening the pull request. `prOpen`: the pull request is open (`land.refresh` looks again).
 * `landed`: in the branch (merged, or its pull request merged), cleanup done or refused.
 * `conflict`: stopped before anything changed. `checksFailed`: a check didn't pass; nothing landed.
 * `prClosed`: closed without merging. `failed`: stopped with `error`. `interrupted`: the engine
 * stopped during it. `push` and `pr` say what had already happened.
 */
export const LandState = z.enum([
  "checking",
  "landing",
  "prOpen",
  "landed",
  "conflict",
  "checksFailed",
  "prClosed",
  "failed",
  "interrupted",
]);
export type LandState = z.infer<typeof LandState>;

/** What Land is doing while it runs. */
export const LandStep = z.enum(["checks", "merge", "push", "pullRequest", "baseUpdate", "cleanup"]);
export type LandStep = z.infer<typeof LandStep>;

/** One line of the retention inventory: something Land removed, or kept and why. */
export const LandInventoryEntry = z.object({
  kind: z.enum(["worktree", "branch", "remoteBranch", "pullRequest", "snapshots", "transcript"]),
  /** What it is: "Worktree folder", "Branch mythra/rate-limit". */
  label: z.string(),
  /** Where it is, or why it stayed. */
  detail: z.string(),
  /** Disk space, when known. */
  bytes: Count.optional(),
});
export type LandInventoryEntry = z.infer<typeof LandInventoryEntry>;

export const LandInventory = z.object({
  removed: z.array(LandInventoryEntry),
  kept: z.array(LandInventoryEntry),
});
export type LandInventory = z.infer<typeof LandInventory>;

/**
 * What to do with the user's own uncommitted changes in files a merge updates (`LandPreview.mine`).
 * `commit`: those files, as they are, on their branch, before the checks. `setAside`: into a Git stash
 * while the branch moves, and back right after, whether it landed or not.
 */
export const LandMine = z.discriminatedUnion("as", [
  z.object({ as: z.literal("commit"), message: z.string().trim().min(1).max(10_000) }),
  z.object({ as: z.literal("setAside") }),
]);
export type LandMine = z.infer<typeof LandMine>;

/** The commit Land made of the user's own changes. */
export const LandMineCommit = z.object({
  /** `intent` is written before the branch moves to it. */
  state: z.enum(["intent", "done"]),
  commit: GitOid,
  parent: GitOid,
  /** What the index had for its files, so an update cut short can be finished. */
  staged: z.string(),
  files: z.array(z.string()),
  folder: z.string(),
});
export type LandMineCommit = z.infer<typeof LandMineCommit>;

/** The user's changes Land set aside and hasn't put back (whole). */
export const LandSetAside = z.object({
  /** The stash's commit, and its name in `git stash list`. */
  stash: GitOid,
  name: z.string(),
  files: z.array(z.string()),
  /** The folder they came from. */
  folder: z.string(),
  /**
   * `away`: Land is moving the branch. `kept`: they couldn't go back, and `land.putBack` does it when
   * asked. `marked`: back, with both versions marked in some files; the stash stays as well.
   */
  state: z.enum(["away", "kept", "marked"]),
  /** Why they're still set aside, in words the UI shows as they are. */
  why: z.string().optional(),
});
export type LandSetAside = z.infer<typeof LandSetAside>;

export const LandRecord = z.object({
  id: z.string(),
  mode: LandMode,
  /** The local branch it lands on; a pull request's base is this branch's upstream. */
  target: z.string(),
  state: LandState,
  step: LandStep.nullable(),
  /** The attempt's commit when Land started. */
  source: GitOid,
  /** What landed or was pushed: the source, or a merge of the target into it. */
  commit: GitOid.optional(),
  /** On `conflict`: the paths both sides change. */
  conflicts: z.array(z.string()).optional(),
  /** The checks that ran first, and the names of those that didn't pass. */
  checks: z.object({ total: Count, failed: z.array(z.string()) }).optional(),
  push: z
    .object({
      remote: z.string(),
      branch: z.string(),
      /** `intent` is written before the push; `unknown`: it stopped and the remote couldn't say. */
      state: z.enum(["intent", "pushed", "unknown"]),
    })
    .optional(),
  pr: z
    .object({
      /** `intent` is written before GitHub is asked; `unknown`: no answer came. */
      state: z.enum(["intent", "open", "merged", "closed", "unknown"]),
      /** `owner/name`, and the base branch on the remote. */
      repo: z.string(),
      base: z.string(),
      url: z.string().optional(),
      number: Count.optional(),
      /**
       * `land.mergePullRequest` asked GitHub to merge it: `intent` is written before it asks, `unknown`
       * when no answer came. `land.refresh` finds out.
       */
      merge: z.object({ method: MergeMethod, state: z.enum(["intent", "unknown"]) }).optional(),
    })
    .optional(),
  /** A digest of the title and body Mythra gave it: words someone changed since are left alone. */
  prWords: z.string().optional(),
  /** After the pull request merged: what happened to the local branch (fast-forward only). */
  baseUpdate: z
    .object({ state: z.enum(["updated", "upToDate", "skipped"]), detail: z.string() })
    .optional(),
  inventory: LandInventory.optional(),
  /** [M5] The user asked for the plan item's tick when they started it (`land.start` `tickPlan`). */
  tickPlan: z.literal(true).optional(),
  /** What the user chose for their own changes in the way, when they started it. */
  mine: LandMine.optional(),
  mineCommit: LandMineCommit.optional(),
  /** Changes still set aside, from this Land or an earlier one of this attempt. */
  setAside: z.array(LandSetAside).optional(),
  /** Why it stopped, in words the UI shows as they are. */
  error: z.string().optional(),
  /** On `failed`: signing in to GitHub in Mythra is what's missing. */
  signIn: z.literal(true).optional(),
  /** On `failed`: trusting the project is what's missing. */
  trust: z.literal(true).optional(),
  /** On `failed`: the Git lock file that stopped it, until `git.removeLock` takes it away. */
  lock: z.string().optional(),
  startedAt: Iso,
  updatedAt: Iso,
});
export type LandRecord = z.infer<typeof LandRecord>;

/** One of the two choices: can it run, and if not, why. */
export const LandChoice = z.object({
  available: z.boolean(),
  /** A sentence the UI shows as it is; null when available. */
  reason: z.string().nullable(),
});
export type LandChoice = z.infer<typeof LandChoice>;

/** One of the user's own uncommitted files that a merge would update. */
export const LandOwnFile = z.object({
  path: z.string(),
  /** `untracked`: not in Git yet. `ignored`: Git is told to leave it out. */
  kind: z.enum(["edited", "deleted", "untracked", "ignored"]),
});
export type LandOwnFile = z.infer<typeof LandOwnFile>;

/** The user's own uncommitted changes in the project folder. */
export const LandOwnChanges = z.object({
  /** In files the merge updates: `land.start` needs `mine` for them. Empty when none is in the way. */
  files: z.array(LandOwnFile),
  /** Whether they can be committed; they can always be set aside. */
  commit: LandChoice,
  /** Changes in other files, which stay as they are: how many, and up to 20 of them. */
  others: z.object({ count: Count, paths: z.array(z.string()) }),
});
export type LandOwnChanges = z.infer<typeof LandOwnChanges>;
