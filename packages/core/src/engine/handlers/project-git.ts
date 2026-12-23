// The commands about a project's repository that no thread asks for: `project.setUpGit` (the one-time
// prompt for a folder added before every project was a repository) and `project.commitChanges` ("Commit
// them first" on the new-thread screen); and what that screen reads, `project.gitState`.
import { isGitError } from "@mythra/git";
import type { Project, ProjectGitSetup, ProjectGitState } from "@mythra/protocol";
import type { EngineCore } from "../core.ts";
import { EngineError, invalidState, notFound } from "../errors.ts";
import { hasCommit } from "../first-commits.ts";
import { withFolderLease } from "../folder-lease.ts";
import { fromGitError } from "../git-ops.ts";
import { openFolder, setUpGit, shownLeftOut } from "../project-git.ts";
import { loadProject } from "../rows.ts";
import { putAggregate } from "../tx.ts";
import { type HandlerCtx, type HandlerTable, onGlobal } from "./context.ts";

const SHOWN_FILES = 20;

async function readyProject(core: EngineCore, id: string): Promise<Project> {
  const p = await loadProject(core.store, id);
  if (!p) throw notFound("project", id);
  if (p.state !== "ready") throw invalidState(p.state, "The project's folder isn't available.");
  return p;
}

async function setUp(ctx: HandlerCtx, a: { projectId: string }) {
  const { core } = ctx;
  const p = await readyProject(core, a.projectId);
  const setup = await withFolderLease(core, p.path, "commit", ctx.cmd.id, async () => {
    const now = await openFolder(core, p.path);
    if (now.root !== p.path) {
      throw invalidState(
        "insideRepository",
        `This folder is inside the repository ${now.root}. Add that folder as a project instead.`,
      );
    }
    if (now.kind === "git" && (await hasCommit(core.ports.git, p.path))) return null;
    return setUpGit(core, p.path, now.kind);
  });
  const now = await openFolder(core, p.path);
  const has = now.kind === "git" ? await hasCommit(core.ports.git, p.path) : undefined;
  return onGlobal(ctx, async (tx) => {
    const latest = await readyProject(core, p.id);
    const { hasCommit: _, ...rest } = latest;
    const next = { ...rest, kind: now.kind, ...(has === undefined ? {} : { hasCommit: has }) };
    putAggregate(tx, "project", next, latest.rev);
    tx.result = setup ? { setup: setup satisfies ProjectGitSetup } : {};
  });
}

async function commit(ctx: HandlerCtx, a: { projectId: string; branch: string; message: string }) {
  const { core } = ctx;
  const { git, features } = core.ports;
  const p = await readyProject(core, a.projectId);
  if (p.kind !== "git") throw new EngineError("NOT_GIT", "This project isn't a Git repository.");
  const done = await withFolderLease(core, p.path, "commit", ctx.cmd.id, async () => {
    // quirk: GIT-018
    const unknown = (await git.hasIdentity?.(p.path)) === false;
    const who = unknown ? ((await features.github?.identity?.()) ?? null) : null;
    return git.commitChanges?.(p.path, { branch: a.branch, message: a.message, who });
  }).catch((err: unknown) => {
    if (isGitError(err, "invalid")) throw invalidState("cantCommit", err.message);
    throw fromGitError(err);
  });
  if (!done) throw new EngineError("CAPABILITY_UNSUPPORTED", "This engine can't commit.");
  return onGlobal(ctx, (tx) => {
    tx.result = { commit: done.commit, files: done.files, ...shownLeftOut(done.leftOut) };
  });
}

export const projectGitHandlers: HandlerTable = {
  "project.setUpGit": setUp,
  "project.commitChanges": commit,
};

/** `project.gitState`: the branches a new thread can start from, and what it wouldn't see. */
export async function projectGitState(
  core: EngineCore,
  a: { projectId: string },
): Promise<ProjectGitState> {
  const { git } = core.ports;
  const p = await readyProject(core, a.projectId);
  const none = { current: null, fallback: null, branches: [], uncommitted: null };
  if (p.kind !== "git" || !git.branches) return none;
  const [branches, changed] = await Promise.all([
    git.branches(p.path).catch((err: unknown) => {
      throw fromGitError(err);
    }),
    git.changedFiles?.(p.path).catch(() => null),
  ]);
  const uncommitted = changed
    ? { count: changed.length, files: changed.slice(0, SHOWN_FILES) }
    : null;
  return { ...branches, uncommitted };
}
