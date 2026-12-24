// Commands: projects, Run config, checks and checkouts (protocol.md §4.3).
import { z } from "zod";
import {
  CheckDraft,
  LeftOutFile,
  MAX_LEFT_OUT,
  MAX_RUN_COMMANDS,
  Project,
  ProjectGitSetup,
  RunCommandDraft,
  RunConfig,
} from "../entities/index.ts";
import {
  CheckId,
  CheckoutId,
  CheckRunId,
  ProjectId,
  RunCommandId,
  RunFindId,
  ThreadId,
} from "../ids.ts";
import { Count, Empty, GitOid, ProviderId } from "../primitives.ts";
import { command, none, opt, req } from "./define.ts";

/**
 * What became of the GitHub repository asked for with a new project (decisions/0017). `created` with
 * a `problem`: it exists, but the folder isn't connected to it, or nothing was pushed to it. `unsure`:
 * the answer never came, so it may exist.
 */
export const ProjectGitHub = z.object({
  state: z.enum(["created", "notCreated", "unsure"]),
  /** The repository's page. */
  url: z.string().nullable(),
  /** What went wrong, as a sentence to show. */
  problem: z.string().nullable(),
});
export type ProjectGitHub = z.infer<typeof ProjectGitHub>;

export const projectCommands = {
  /**
   * Adopts a folder. In a repository the project is the whole repository, even for a folder inside it
   * (`wholeRepository` then has its top). A folder in none becomes one, with a first commit of its files,
   * and `setup` says how that went. A project that's already here isn't changed that way.
   */
  "project.add": command(
    "host",
    none,
    z.object({ path: z.string().min(1), name: z.string().optional() }),
    z.object({
      projectId: ProjectId,
      setup: ProjectGitSetup.optional(),
      wholeRepository: z.string().optional(),
    }),
  ),
  /**
   * Makes a project's plain folder a repository with a first commit, as `project.add` does, or makes the
   * first commit in one that has none. Refused while anything works in the folder. No `setup`: there was
   * nothing to do.
   */
  "project.setUpGit": command(
    "host",
    none,
    z.object({ projectId: ProjectId }),
    z.object({ setup: ProjectGitSetup.optional() }),
  ),
  /**
   * Commits everything uncommitted in the project folder on the branch checked out there, which has to
   * be `branch`. New files that look like secrets, are very large or are repositories stay uncommitted.
   * Pushes nothing. Refused while anything works in the folder.
   */
  "project.commitChanges": command(
    "host",
    none,
    z.object({
      projectId: ProjectId,
      branch: z.string().min(1),
      message: z.string().trim().min(1).max(10_000),
    }),
    z.object({
      commit: z.string(),
      files: Count,
      leftOut: z.array(LeftOutFile).max(MAX_LEFT_OUT),
      leftOutCount: Count,
    }),
  ),
  /**
   * Creates the empty folder `name` in `parent` (absolute, existing), runs `git init` in it, makes
   * an empty first commit, and adopts it as `project.add` would. A user without a Git identity gets
   * the GitHub account's, in this repository only; with neither there's no commit. An existing folder
   * is used only when it's empty. With `github`, also makes a private repository of that name on the
   * account Mythra is signed in to, as `origin`, and pushes that commit; when that fails the project
   * is still made, and the result's `github` says so.
   */
  "project.create": command(
    "host",
    none,
    z.object({
      parent: z.string().min(1),
      name: z.string().min(1).max(255),
      github: z.object({ name: z.string().min(1).max(100) }).optional(),
    }),
    z.object({ projectId: ProjectId, path: z.string(), github: ProjectGitHub.optional() }),
  ),
  /**
   * Clones a repository into the new folder `name` in `parent`, with its Git LFS files, and adopts it.
   * `source`: `owner/name` on GitHub, or a URL. Answers when it's done; the `github` topic says how far it
   * is, and `github.cancelClone` stops it. One at a time. When it fails or is stopped, the folder is
   * removed again. `problem`: the project is there, but something about it isn't (its LFS files).
   */
  "project.clone": command(
    "host",
    none,
    z.object({
      parent: z.string().min(1),
      source: z.string().min(1).max(2_000),
      name: z.string().min(1).max(255),
    }),
    z.object({ projectId: ProjectId, path: z.string(), problem: z.string().nullable() }),
  ),
  /**
   * Makes a GitHub repository for a project that has none, adds it as a remote (`origin`, or `github` when
   * that's taken), and pushes the branch checked out in the project folder. Refused unless the project
   * has a branch with a commit and no remote on GitHub.
   */
  "project.publish": command(
    "host",
    none,
    z.object({ projectId: ProjectId, name: z.string().min(1).max(100), private: z.boolean() }),
    z.object({ github: ProjectGitHub }),
  ),
  /**
   * Pushes the project folder's branch to its remote: exactly `commit`, if the remote branch is still at
   * `tip` (both from `git.remote`). Never forced, asked once. `rejected`: the remote moved, and nothing
   * was pushed. `unknown`: no answer came in time. `failed`: `problem` says why.
   */
  "git.push": command(
    "host",
    none,
    z.object({
      projectId: ProjectId,
      branch: z.string().min(1),
      commit: GitOid,
      tip: GitOid.nullable(),
    }),
    z.object({
      state: z.enum(["pushed", "rejected", "unknown", "failed"]),
      problem: z.string().nullable(),
      signIn: z.boolean(),
      /** Trusting the project is what's missing. */
      trust: z.literal(true).optional(),
    }),
  ),
  "project.update": command(
    "host",
    opt("project"),
    z.object({
      projectId: ProjectId,
      patch: Project.pick({
        name: true,
        worktreeSetupCommand: true,
        defaultProvider: true,
        defaultModel: true,
      }).partial(),
    }),
    Empty,
  ),
  "project.trust": command(
    "host",
    req("project"),
    z.object({ projectId: ProjectId, trusted: z.boolean() }),
    Empty,
  ),
  "project.remove": command("host", req("project"), z.object({ projectId: ProjectId }), Empty),
  "project.restore": command("host", req("project"), z.object({ projectId: ProjectId }), Empty),
  "project.relink": command(
    "host",
    req("project"),
    z.object({ projectId: ProjectId, path: z.string().min(1) }),
    Empty,
  ),

  /**
   * Changes the project's Run commands in one step: only the ones named here, so two edits at once
   * don't undo each other. A command without an `id` is new, and its name must be free.
   */
  "runConfig.edit": command(
    "host",
    none,
    z.object({
      projectId: ProjectId,
      save: z
        .array(RunCommandDraft.extend({ id: RunCommandId.optional() }))
        .max(MAX_RUN_COMMANDS)
        .optional(),
      remove: z.array(RunCommandId).optional(),
      /** The name of the command Run starts from now on. */
      makeDefault: z.string().optional(),
    }),
    z.object({ config: RunConfig }),
  ),
  "runConfig.find": command(
    "host",
    none,
    z.object({ projectId: ProjectId, provider: ProviderId, model: z.string().min(1) }),
    z.object({ runFindId: RunFindId }),
  ),
  "runConfig.dismissSuggestion": command("host", none, z.object({ runFindId: RunFindId }), Empty),

  /** Saving is the user's approval. */
  "checks.save": command(
    "host",
    { expectRev: "reqWithCheckId", target: "checkDefinition" },
    z.object({
      projectId: ProjectId,
      checkId: CheckId.optional(),
      draft: CheckDraft,
      /** `reproduction` only, which needs it (M4.4): the check is for this thread's task. */
      threadId: ThreadId.optional(),
      /**
       * Whose version of the scripts the command runs is approved. `base` (default): the one the task
       * started with, else the project folder's, else this attempt's for a script only it has.
       * `attempt`: this attempt's first, as its latest Receipt has it.
       */
      scripts: z.enum(["base", "attempt"]).optional(),
    }),
    z.object({ checkId: CheckId, version: z.int().positive() }),
  ),
  "checks.reapprove": command(
    "host",
    req("checkDefinition"),
    z.object({ checkId: CheckId }),
    z.object({ version: z.int().positive() }),
  ),
  "checks.setEnabled": command(
    "host",
    req("checkDefinition"),
    z.object({ checkId: CheckId, enabled: z.boolean() }),
    Empty,
  ),
  "checks.remove": command("host", req("checkDefinition"), z.object({ checkId: CheckId }), Empty),
  "checks.run": command(
    "host",
    none,
    /**
     * Default: every approved candidate check. A reproduction check has to be named, and runs on the
     * files of the thread's latest Receipt.
     */
    z.object({ threadId: ThreadId, checkIds: z.array(CheckId).optional() }),
    z.object({ checkRunIds: z.array(CheckRunId) }),
  ),
  "checks.cancel": command("stop", none, z.object({ checkRunId: CheckRunId }), Empty),

  /**
   * Removes a managed worktree. Refuses active leases (a turn, check, Run session or terminal);
   * refuses uncommitted work unless `discardUncommitted`. The branch is deleted only when no
   * commit on it is missing from the base and the other branches (kept work stays).
   */
  "checkout.remove": command(
    "host",
    req("checkout"),
    z.object({ checkoutId: CheckoutId, discardUncommitted: z.boolean() }),
    z.object({
      freedBytes: Count,
      branch: z
        .object({ name: z.string(), deleted: z.boolean(), keptReason: z.string().optional() })
        .optional(),
    }),
  ),
  /**
   * Deletes a Git index lock (`index.lock`) that a stopped Git command left in the thread's
   * repository. Refused while a Git command may be using it, or it was only just written.
   * `removed` is false when it had gone by itself.
   */
  "git.removeLock": command(
    "host",
    none,
    z.object({ threadId: ThreadId, lock: z.string().min(1) }),
    z.object({ removed: z.boolean() }),
  ),
  "checkout.resolveQuarantine": command(
    "host",
    req("checkout"),
    z.object({ checkoutId: CheckoutId, action: z.enum(["recheck", "terminate"]) }),
    z.object({ state: z.enum(["free", "quarantined"]) }),
  ),
} as const;
