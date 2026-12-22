// The private GitHub repository for a new project (decisions/0017): made with the REST API, set as
// the folder's `origin`, and the first commit pushed to it. Each step is tried once, and the answer
// says in words what became of it.
import { addOrigin, type Git, pushFirstCommit } from "@mythra/git";
import type { ProjectGitHub } from "@mythra/protocol";
import type { SignIn } from "./account.ts";
import { ask, type GitHubSite } from "./http.ts";

export type RepositoryResult = ProjectGitHub & {
  /** GitHub didn't take the token. */
  rejected?: true;
};

const notMade = (problem: string): RepositoryResult => ({
  state: "notCreated",
  url: null,
  problem,
});

export const OFFLINE = "GitHub couldn't be reached. Check your internet connection.";

// quirk: GIT-035
export async function makeRepository(
  git: Git,
  site: GitHubSite,
  signIn: SignIn,
  o: { folder: string; name: string; committed: boolean },
): Promise<RepositoryResult> {
  const { name } = o;
  const r = await ask({
    url: `${site.api}/user/repos`,
    method: "POST",
    token: signIn.token,
    json: { name, private: true, auto_init: false },
    timeoutMs: 60_000,
  });
  if (r.kind === "offline") return notMade(OFFLINE);
  if (r.kind === "noAnswer" || r.status >= 500) {
    const problem = `GitHub didn't answer, so ${name} may or may not have been made. Look on GitHub before you make it again.`;
    return { state: "unsure", url: null, problem };
  }
  if (r.status === 401) return { ...notMade(""), rejected: true };
  if (r.status !== 201) {
    const said = JSON.stringify(r.body.errors ?? "");
    if (r.status === 422 && /already exists/i.test(said)) {
      return notMade(`You already have a repository named ${name} on GitHub.`);
    }
    const why = typeof r.body.message === "string" ? r.body.message : `HTTP ${r.status}`;
    return notMade(`GitHub's answer: ${why.split(signIn.token).join("…").slice(0, 200)}`);
  }

  // Only ever a repository on this site: the token is offered to the address `origin` has.
  const full = typeof r.body.full_name === "string" ? r.body.full_name : "";
  const path = /^[\w-]+\/[\w.-]+$/.test(full) ? full : `${signIn.account.login}/${name}`;
  const url = `${site.web}/${path}`;
  const made = (problem: string | null): RepositoryResult => ({ state: "created", url, problem });
  try {
    await addOrigin(git, o.folder, `${url}.git`);
  } catch {
    return made(
      `${name} is on GitHub, but the project's folder couldn't be connected to it, so nothing was pushed.`,
    );
  }
  if (!o.committed) {
    return made(
      `${name} is on GitHub, but it's empty: the project has no commits yet, so there was nothing to push.`,
    );
  }
  const pushed = await pushFirstCommit(git, o.folder, { site: site.web, token: signIn.token });
  if (pushed === "pushed") return made(null);
  const what =
    pushed === "failed"
      ? "the project's first commit wasn't pushed to it"
      : "pushing the project's first commit took too long, so it may still be empty";
  return made(
    `${name} is on GitHub, but ${what}. To push it, run git push -u origin HEAD in the project's folder.`,
  );
}
