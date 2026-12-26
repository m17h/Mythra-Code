// Global-lane commands: projects, trust, tasks and settings.
import { basename } from "node:path";
import {
  DEFAULT_EFFORT,
  DEFAULT_INBOX_SETTINGS,
  DEFAULT_SUBAGENTS_AT_ONCE,
  DEFAULT_TITLE_SETTINGS,
  DEFAULT_USAGE_SHOW,
  DEFAULT_WINDOW_CLOSE,
  type Project,
  type ProjectGitSetup,
  type ProjectId,
  repoNameProblem,
  type Settings,
  type SettingsPatch,
  type Task,
} from "@mythra/protocol";
import { cloneProject, publishProject } from "../../remotes/projects.ts";
import { gitProject } from "../../remotes/status.ts";
import { upsertRow } from "../../store/sql.ts";
import { switchWrites } from "../../usage-counts/switch.ts";
import { applyBillingChoices, billingChoices } from "../billing-choice.ts";
import { insideChats } from "../chats.ts";
import { checkRev, EngineError, invalidState, notFound, unsupported } from "../errors.ts";
import { differs, hasCommit } from "../first-commits.ts";
import type { RepoProbe } from "../ports.ts";
import { openFolder, setUpGit } from "../project-git.ts";
import { loadProject, loadSettings, loadTask, parseDoc } from "../rows.ts";
import { Lanes, patch } from "../support.ts";
import { putAggregate, putSettings, type Tx } from "../tx.ts";
import { type HandlerCtx, type HandlerTable, onGlobal } from "./context.ts";
import { createProjectFolder } from "./project-folder.ts";

async function project(ctx: HandlerCtx, id: string): Promise<Project> {
  const p = await loadProject(ctx.core.store, id);
  if (!p) throw notFound("project", id);
  checkRev(p.rev, ctx.expectRev);
  return p;
}

async function task(ctx: HandlerCtx, id: string): Promise<Task> {
  const t = await loadTask(ctx.core.store, id);
  if (!t) throw notFound("task", id);
  checkRev(t.rev, ctx.expectRev);
  return t;
}

function mergeSettings(s: Settings, p: SettingsPatch): Settings {
  const providers = { ...s.providers };
  for (const [id, change] of Object.entries(p.providers ?? {})) {
    const key = id as keyof typeof providers;
    providers[key] = patch({ isolated: false, ...providers[key] }, change);
  }
  return {
    ...s,
    providers,
    engine: patch(s.engine, p.engine),
    editor: patch(s.editor, p.editor),
    terminal: patch(s.terminal, p.terminal),
    voice: patch(s.voice, p.voice),
    relay: patch(s.relay, p.relay),
    worktrees: mergeWorktrees(s.worktrees, p.worktrees),
    remote: patch(s.remote, p.remote),
    notifications: patch(s.notifications ?? { enabled: true }, p.notifications),
    titles: patch(s.titles ?? DEFAULT_TITLE_SETTINGS, p.titles),
    window: patch(s.window ?? { onClose: DEFAULT_WINDOW_CLOSE }, p.window),
    subagentGuidance: p.subagentGuidance ?? s.subagentGuidance ?? "",
    subagentsAtOnce: patch(s.subagentsAtOnce ?? DEFAULT_SUBAGENTS_AT_ONCE, p.subagentsAtOnce),
    usage: patch(s.usage ?? { show: DEFAULT_USAGE_SHOW }, p.usage),
    inbox: patch(s.inbox ?? DEFAULT_INBOX_SETTINGS, p.inbox),
    favoriteModels: p.favoriteModels ?? s.favoriteModels ?? [],
    defaultEffort: p.defaultEffort ?? s.defaultEffort ?? DEFAULT_EFFORT,
    ...mergeOnboarding(s.onboarding, p.onboarding),
    usageCounts: patch(s.usageCounts ?? { enabled: true }, p.usageCounts),
  };
}

/** Finished is for good, and only the engine starts it (`loadSettings`). */
function mergeOnboarding(
  s: Settings["onboarding"],
  p: SettingsPatch["onboarding"],
): Pick<Settings, "onboarding"> {
  if (!s) return {};
  return { onboarding: s.state === "finished" ? s : patch(s, p) };
}

/** `diskBudgetBytes: null` takes the budget away; anything else merges like the rest. */
function mergeWorktrees(s: Settings["worktrees"], p: SettingsPatch["worktrees"]) {
  const { diskBudgetBytes: budget, ...rest } = p ?? {};
  const { diskBudgetBytes: _, ...kept } = patch(s, rest);
  const next = budget === undefined ? s.diskBudgetBytes : budget;
  return next === null || next === undefined ? kept : { ...kept, diskBudgetBytes: next };
}

/** Chats' folders belong to the engine's chats project, never to a project of the user's. */
function refuseChatsFolder(ctx: HandlerCtx, path: string): void {
  if (insideChats(ctx.core, path)) {
    throw new EngineError(
      "INVALID_PARAMS",
      "That folder holds Mythra's chats. Choose another one.",
    );
  }
}

const liveAt = async (ctx: HandlerCtx, root: string) =>
  parseDoc<Project>(
    await ctx.core.store.get("SELECT doc FROM projects WHERE path = ? AND state != 'removed'", [
      root,
    ]),
  );

/** One folder is set up at a time: two clicks don't run `git init` over each other. */
const settingUp = new WeakMap<object, Lanes>();
function setUpLane(ctx: HandlerCtx, root: string) {
  const lanes = settingUp.get(ctx.core) ?? new Lanes();
  settingUp.set(ctx.core, lanes);
  return lanes.lane(root);
}

/**
 * A folder in no repository becomes one before it's added (H3). One that's a project already isn't:
 * the user added it when Mythra left folders as they were, so there Mythra asks (`project.setUpGit`).
 */
async function prepare(ctx: HandlerCtx, probe: RepoProbe): Promise<ProjectGitSetup | null> {
  if (!ctx.core.ports.git.firstFiles || probe.kind === "git") return null;
  return setUpLane(ctx, probe.root).run(async () => {
    if (await liveAt(ctx, probe.root)) return null;
    const now = await openFolder(ctx.core, probe.root);
    return now.kind === "git" ? null : setUpGit(ctx.core, probe.root, "folder");
  });
}

/** The live project at `path`'s root, or a new one written in `tx`. */
async function adopt(
  ctx: HandlerCtx,
  tx: Tx,
  at: string,
  path: string,
  name: string | undefined,
): Promise<Project> {
  const { git, ids } = ctx.core.ports;
  const probe = await openFolder(ctx.core, path);
  refuseChatsFolder(ctx, probe.root);
  const existing = await liveAt(ctx, probe.root);
  const has = probe.kind === "git" ? await hasCommit(git, probe.root) : undefined;
  if (existing) {
    // Its folder may have become a repository since, or stopped being one.
    const { hasCommit: had, ...rest } = existing;
    const now = has ?? (probe.kind === "git" ? had : undefined);
    const repo = { kind: probe.kind, ...(now === undefined ? {} : { hasCommit: now }) };
    if (!differs(existing, repo)) return existing;
    return putAggregate(tx, "project", { ...rest, ...repo }, existing.rev);
  }
  const p: Project = {
    id: ids.next("ProjectId"),
    rev: 0,
    name: name ?? basename(probe.root),
    path: probe.root,
    hostId: ctx.core.hostId,
    kind: probe.kind,
    ...(has === undefined ? {} : { hasCommit: has }),
    state: "ready",
    trusted: false,
    worktreeSetupCommand: null,
    createdAt: at,
  };
  putAggregate(tx, "project", p, null);
  return p;
}

export const projectHandlers: HandlerTable = {
  "project.add": async (ctx, a: { path: string; name?: string }) => {
    const { core } = ctx;
    const probe = await openFolder(core, a.path);
    refuseChatsFolder(ctx, probe.root);
    const setup = await prepare(ctx, probe);
    const whole = (await core.ports.git.realPath(a.path)) !== probe.root;
    return onGlobal(ctx, async (tx, at) => {
      tx.result = {
        projectId: (await adopt(ctx, tx, at, probe.root, a.name)).id,
        ...(setup ? { setup } : {}),
        ...(whole ? { wholeRepository: probe.root } : {}),
      };
    });
  },

  /**
   * M3.16: a new folder and repository with a first commit, then adopted like `project.add`. A GitHub repository that
   * couldn't be made never fails the command. If the engine dies on the way, a resend finds a folder
   * that isn't empty and is refused, so GitHub is never asked twice for one command.
   */
  "project.create": async (ctx, a: { parent: string; name: string; github?: { name: string } }) => {
    refuseChatsFolder(ctx, a.parent);
    const problem = a.github && repoNameProblem(a.github.name);
    if (problem) throw new EngineError("INVALID_PARAMS", `GitHub repository: ${problem}`);
    const { git, features } = ctx.core.ports;
    const hub = features.github;
    if (a.github && !hub?.makeRepository) throw unsupported("making a GitHub repository");
    const identity = async () => (await hub?.identity?.()) ?? null;
    const made = await createProjectFolder(git, a, identity, ctx.core.log);
    const repo = { private: true, remote: "origin", ...made };
    const github = a.github && (await hub?.makeRepository?.({ ...repo, name: a.github.name }));
    return onGlobal(ctx, async (tx, at) => {
      const p = await adopt(ctx, tx, at, made.folder, a.name);
      tx.result = { projectId: p.id, path: p.path, ...(github ? { github } : {}) };
    });
  },

  /** A clone, adopted like `project.add`. A resend after the engine died finds the folder in use. */
  "project.clone": async (ctx, a: { parent: string; source: string; name: string }) => {
    refuseChatsFolder(ctx, a.parent);
    const { folder, problem } = await cloneProject(ctx, a);
    return onGlobal(ctx, async (tx, at) => {
      const p = await adopt(ctx, tx, at, folder, a.name);
      tx.result = { projectId: p.id, path: p.path, problem };
    });
  },

  "project.publish": async (ctx, a: { projectId: ProjectId; name: string; private: boolean }) => {
    const p = await gitProject(ctx.core, a.projectId);
    const github = await publishProject(ctx, p, { name: a.name, private: a.private });
    return onGlobal(ctx, (tx) => {
      tx.result = { github };
    });
  },

  "project.update": (ctx, a: { projectId: string; patch: Partial<Project> }) =>
    onGlobal(ctx, async (tx) => {
      const p = await project(ctx, a.projectId);
      putAggregate(tx, "project", { ...p, ...a.patch }, p.rev);
    }),

  "project.trust": (ctx, a: { projectId: string; trusted: boolean }) =>
    onGlobal(ctx, async (tx, at) => {
      const p = await project(ctx, a.projectId);
      tx.write(
        upsertRow(
          "project_trust",
          {
            project_id: p.id,
            trusted: a.trusted,
            decided_at: at,
            decided_by: ctx.cmd.principal.id,
          },
          ["project_id"],
        ),
      );
      putAggregate(tx, "project", { ...p, trusted: a.trusted }, p.rev);
    }),

  "project.remove": (ctx, a: { projectId: string }) =>
    onGlobal(ctx, async (tx) => {
      const p = await project(ctx, a.projectId);
      const busy = await ctx.core.store.get(
        `SELECT 1 FROM turns WHERE status IN ('starting', 'running', 'stopping')
           AND thread_id IN (SELECT id FROM threads WHERE project_id = ?)`,
        [p.id],
      );
      if (busy) throw invalidState(p.state, "stop the project's running turns first");
      putAggregate(tx, "project", { ...p, state: "removed" }, p.rev);
    }),

  "project.restore": (ctx, a: { projectId: string }) =>
    onGlobal(ctx, async (tx) => {
      const p = await project(ctx, a.projectId);
      if (p.state !== "removed") throw invalidState(p.state, "the project isn't removed");
      putAggregate(tx, "project", { ...p, state: "ready" }, p.rev);
    }),

  "task.update": (ctx, a: { taskId: string; title?: string }) =>
    onGlobal(ctx, async (tx) => {
      const t = await task(ctx, a.taskId);
      putAggregate(
        tx,
        "task",
        { ...t, ...(a.title === undefined ? {} : { title: a.title }) },
        t.rev,
      );
    }),

  "task.archive": (ctx, a: { taskId: string; archived: boolean }) =>
    onGlobal(ctx, async (tx) => {
      const t = await task(ctx, a.taskId);
      if (!a.archived && t.state !== "archived") throw invalidState(t.state, "not archived");
      putAggregate(tx, "task", { ...t, state: a.archived ? "archived" : "open" }, t.rev);
    }),

  "settings.update": (ctx, a: { patch: SettingsPatch }) =>
    onGlobal(ctx, async (tx, at) => {
      const { settings, stored } = await loadSettings(ctx.core.store, ctx.core.worktreeRoots);
      checkRev(settings.rev, ctx.expectRev);
      const next = putSettings(tx, mergeSettings(settings, a.patch), stored, ctx.core.hostId, at);
      tx.write(...switchWrites(settings, next, at));
      // A new billing choice applies to the sessions opened after it: the provider is detected
      // again, so the next binding captures it (decisions/0011).
      const was = JSON.stringify(billingChoices(settings));
      if (JSON.stringify(billingChoices(next)) !== was) {
        const core = ctx.core;
        tx.afterCommit(() => {
          applyBillingChoices(core, next).catch((err) =>
            core.log("re-detecting a provider after a billing change failed", err),
          );
        });
      }
    }),

  /** The one Agent Relay hint in Settings, dismissed for good. */
  "relay.dismissHint": (ctx) =>
    onGlobal(ctx, async (tx, at) => {
      const { settings, stored } = await loadSettings(ctx.core.store, ctx.core.worktreeRoots);
      checkRev(settings.rev, ctx.expectRev);
      if (settings.relay.hintDismissed) return;
      const patch = { relay: { hintDismissed: true } };
      putSettings(tx, mergeSettings(settings, patch), stored, ctx.core.hostId, at);
    }),
};
