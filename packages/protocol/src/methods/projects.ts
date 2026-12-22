// Commands: projects, Run config, checks and checkouts (protocol.md §4.3).
import { z } from "zod";
import { CheckDraft, Project } from "../entities/index.ts";
import { CheckId, CheckoutId, CheckRunId, ProjectId, RunFindId, ThreadId } from "../ids.ts";
import { Count, Empty, ProviderId } from "../primitives.ts";
import { command, none, opt, req } from "./define.ts";

export const projectCommands = {
  "project.add": command(
    "host",
    none,
    z.object({ path: z.string().min(1), name: z.string().optional() }),
    z.object({ projectId: ProjectId }),
  ),
  /**
   * Creates the empty folder `name` in `parent` (absolute, existing), optionally runs `git init`
   * in it, and adopts it as `project.add` would. An existing folder is used only when it's empty.
   */
  "project.create": command(
    "host",
    none,
    z.object({
      parent: z.string().min(1),
      name: z.string().min(1).max(255),
      git: z.boolean().optional(),
    }),
    z.object({ projectId: ProjectId, path: z.string() }),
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

  "runConfig.set": command(
    "host",
    req("project"),
    z.object({
      projectId: ProjectId,
      run: z.string().nullable(),
      beforeEachRun: z.string().nullable(),
      /** Relative to the checkout. */
      cwd: z.string().optional(),
    }),
    Empty,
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
  "checkout.resolveQuarantine": command(
    "host",
    req("checkout"),
    z.object({ checkoutId: CheckoutId, action: z.enum(["recheck", "terminate"]) }),
    z.object({ state: z.enum(["free", "quarantined"]) }),
  ),
} as const;
