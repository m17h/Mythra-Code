// The name and email commits are made with: is there one, and giving a repository Mythra just made
// one of its own (decisions/0017, 7).
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { configEnv } from "./git-config-env.ts";
import type { Env, Git } from "./run.ts";

export interface GitIdentity {
  name: string;
  email: string;
}

/** Makes one command's commit `who`'s; nothing for null, so Git finds the user's own. */
export function identityVars(who: GitIdentity | null): Env {
  if (!who) return {};
  return {
    GIT_AUTHOR_NAME: who.name,
    GIT_AUTHOR_EMAIL: who.email,
    GIT_COMMITTER_NAME: who.name,
    GIT_COMMITTER_EMAIL: who.email,
  };
}

// quirk: GIT-018
/**
 * Whether Git finds a name and an email to commit with, from any config it reads, and without
 * guessing them from the computer's name. Without `cwd`: outside every repository.
 */
export async function hasIdentity(git: Git, cwd?: string): Promise<boolean> {
  const at = cwd ?? realpathSync.native(tmpdir());
  const env = {
    ...configEnv([["user.useConfigOnly", "true"]]),
    ...(cwd === undefined ? { GIT_CEILING_DIRECTORIES: dirname(at) } : {}),
  };
  for (const who of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    const r = await git.run(["var", who], { cwd: at, env, okCodes: [0, 1, 128] });
    if (r.code !== 0) return false;
  }
  return true;
}

// quirk: GIT-018
/**
 * Writes the parts of an identity Git doesn't find to this repository's own config, never the
 * global one. Only for a repository Mythra just made: anyone else's config is theirs.
 */
export async function fillIdentity(git: Git, cwd: string, who: GitIdentity): Promise<void> {
  if (await hasIdentity(git, cwd)) return;
  for (const [key, value] of [
    ["user.name", who.name],
    ["user.email", who.email],
  ] as const) {
    const r = await git.run(["config", "--get", key], { cwd, okCodes: [0, 1] });
    if (r.stdout.toString("utf8").trim() !== "") continue;
    await git.run(["config", "--local", "--", key, value], { cwd });
  }
}
