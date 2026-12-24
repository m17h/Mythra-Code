// Mythra's own sign-in to GitHub (decisions/0017, 7). The token never leaves the engine: this is all
// a client learns about it.
import { z } from "zod";
import { Count, GitOid } from "../primitives.ts";

/** How far a clone is. `largeFiles`: the repository's Git LFS files. */
export const CloneProgress = z.object({
  /** The new folder's name. */
  name: z.string(),
  step: z.enum(["connecting", "downloading", "unpacking", "files", "largeFiles"]),
  /** Of this step; null while Git doesn't say. */
  percent: z.int().min(0).max(100).nullable(),
});
export type CloneProgress = z.infer<typeof CloneProgress>;

export const GitHubStatus = z.object({
  /** `waiting`: GitHub's page is open in the user's browser, and the engine waits for it to come back. */
  state: z.enum(["signedOut", "waiting", "signedIn"]),
  /** False in a build without Mythra's GitHub OAuth App: signing in can't work there. */
  available: z.boolean(),
  /** While signed in. */
  account: z.object({ login: z.string(), name: z.string().nullable() }).nullable(),
  /** Why the last sign-in didn't work, or why it ended by itself, as a sentence to show. */
  problem: z.string().nullable(),
  /** The repository being cloned (`project.clone`); absent when none is. */
  clone: CloneProgress.optional(),
});
export type GitHubStatus = z.infer<typeof GitHubStatus>;

/** How a project's branch and its branch on the remote differ, asked of the remote just now. */
export const RemoteStatus = z.object({
  /** The branch checked out in the project folder; null when it's on none, or has no commit. */
  branch: z.string().nullable(),
  /** Its commit, which `git.push` sends. */
  commit: GitOid.nullable(),
  /** The remote it goes to and the branch there; null without a remote. */
  remote: z.string().nullable(),
  remoteBranch: z.string().nullable(),
  /** `owner/name` when that remote is on GitHub, and its page. */
  repo: z.string().nullable(),
  url: z.string().nullable(),
  /** The remote branch's tip: null when it isn't there yet, and when the remote couldn't be asked. */
  tip: GitOid.nullable(),
  ahead: Count,
  behind: Count,
  /** Why the remote couldn't be asked, as a sentence to show; `ahead` and `behind` say nothing then. */
  problem: z.string().nullable(),
  /** Signing in to GitHub in Mythra is what's missing. */
  signIn: z.boolean(),
  /** Trusting the project (`project.trust`) is what's missing: it needs hooks or Git settings of its own. */
  trust: z.literal(true).optional(),
});
export type RemoteStatus = z.infer<typeof RemoteStatus>;

export const MergeMethod = z.enum(["merge", "squash", "rebase"]);
export type MergeMethod = z.infer<typeof MergeMethod>;

/** An attempt's pull request on GitHub, and whether the user can merge it there now. */
export const PullRequestInfo = z.object({
  state: z.enum(["open", "merged", "closed"]),
  number: Count,
  title: z.string(),
  repo: z.string(),
  base: z.string(),
  /** The commit that would be merged; `land.mergePullRequest` merges no other. */
  head: GitOid,
  /** The ways the repository allows, GitHub's default for this account first. */
  methods: z.array(MergeMethod),
  /** Why it can't be merged now, as a sentence to show; null when it can. */
  blocked: z.string().nullable(),
  /** What GitHub warns about although it can be merged (a check that failed); null for nothing. */
  warning: z.string().nullable(),
});
export type PullRequestInfo = z.infer<typeof PullRequestInfo>;

/** One of the signed-in account's repositories. */
export const GitHubRepository = z.object({
  /** `owner/name`. */
  name: z.string(),
  private: z.boolean(),
  description: z.string().nullable(),
});
export type GitHubRepository = z.infer<typeof GitHubRepository>;
