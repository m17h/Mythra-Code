// A project's repository on GitHub: `project.clone` brings one here as a new project, and
// `project.publish` puts a project that isn't there on it (protocol.md §6 "Remotes").
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type Git, isGitError, locateHead } from "@mythra/git";
import { type Project, type ProjectGitHub, repoNameProblem } from "@mythra/protocol";
import { EngineError, invalidState, unsupported } from "../engine/errors.ts";
import type { HandlerCtx } from "../engine/handlers/context.ts";
import { newFolder } from "../engine/handlers/project-folder.ts";
import { gitHubRepoAt, remoteProblem } from "./status.ts";

/** The new folder with the clone in it, and what's missing there. When it fails the folder goes again. */
export async function cloneProject(
  ctx: HandlerCtx,
  a: { parent: string; source: string; name: string },
): Promise<{ folder: string; problem: string | null }> {
  const hub = ctx.core.ports.features.github;
  if (!hub?.clone) throw unsupported("cloning a repository");
  const { folder, made } = await newFolder(ctx.core.ports.git, a);
  try {
    return { folder, problem: await hub.clone({ source: a.source, target: folder }) };
  } catch (err) {
    // The folder was empty and is this command's own, so all that's in it came from the clone.
    await clear(folder, made).catch((e) => ctx.core.log(`removing ${folder} failed`, e));
    if (!isGitError(err)) throw err;
    if (err.code === "aborted") throw invalidState("cancelled", "The clone was stopped.");
    if (err.code === "invalid") throw new EngineError("INVALID_PARAMS", err.message);
    const state = err.code === "github-sign-in" ? "signIn" : "cloneFailed";
    throw invalidState(state, remoteProblem(err, "The repository"));
  }
}

// quirk: PLATFORM-096
/** A Git that was just stopped may still hold a file for a moment. */
async function clear(folder: string, made: boolean): Promise<void> {
  const how = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
  if (made) return rm(folder, how);
  for (const name of await readdir(folder)) await rm(join(folder, name), how);
}

/** The remotes a repository has, by name, each with whether it's on GitHub. */
async function remotes(git: Git, cwd: string): Promise<Map<string, boolean>> {
  const r = await git.run(["config", "--get-regexp", "^remote\\..*\\.url$"], {
    cwd,
    okCodes: [0, 1],
  });
  const all = new Map<string, boolean>();
  for (const line of r.stdout.toString("utf8").split("\n")) {
    const m = /^remote\.(.+)\.url (.*)$/.exec(line);
    if (m?.[1]) all.set(m[1], gitHubRepoAt(git, m[2] ?? null) !== null);
  }
  return all;
}

export async function publishProject(
  ctx: HandlerCtx,
  p: Project,
  a: { name: string; private: boolean },
): Promise<ProjectGitHub> {
  const hub = ctx.core.ports.features.github;
  if (!hub?.makeRepository) throw unsupported("making a GitHub repository");
  const problem = repoNameProblem(a.name);
  if (problem) throw new EngineError("INVALID_PARAMS", problem);
  const { git } = ctx.core.ports.land;
  const { branch, head } = await locateHead(git, p.path);
  if (!head)
    throw invalidState("noCommit", "This project has no commits yet. Commit something first.");
  if (!branch) throw invalidState("detached", "The project folder isn't on a branch.");
  const known = await remotes(git, p.path);
  if ([...known.values()].includes(true)) {
    throw invalidState("onGitHub", "This project already has a repository on GitHub.");
  }
  const remote = ["origin", "github"].find((name) => !known.has(name));
  if (!remote) {
    throw invalidState("remotes", "This project already has remotes named origin and github.");
  }
  return hub.makeRepository({ folder: p.path, ...a, remote, committed: true });
}
