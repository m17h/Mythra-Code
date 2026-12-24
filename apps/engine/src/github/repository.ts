// The GitHub repository for a project, new or not (decisions/0017): made with the REST API, added to the
// folder as a remote, and the folder's branch pushed to it. Each step is tried once, and the answer says
// in words what became of it. And the account's repositories, to choose one to clone.
import { addRemote, type Git, pushHead } from "@mythra/git";
import type { GitHubRepository, ProjectGitHub } from "@mythra/protocol";
import type { SignIn } from "./account.ts";
import { ask, type GitHubSite } from "./http.ts";
import { type Api, answered, githubSaid } from "./pulls.ts";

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
  o: { folder: string; name: string; private: boolean; remote: string; committed: boolean },
): Promise<RepositoryResult> {
  const { name } = o;
  const r = await ask({
    url: `${site.api}/user/repos`,
    method: "POST",
    token: signIn.token,
    json: { name, private: o.private, auto_init: false },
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

  // Only ever a repository on this site: the token is offered to the address the remote has.
  const full = typeof r.body.full_name === "string" ? r.body.full_name : "";
  const path = /^[\w-]+\/[\w.-]+$/.test(full) ? full : `${signIn.account.login}/${name}`;
  const url = `${site.web}/${path}`;
  const made = (problem: string | null): RepositoryResult => ({ state: "created", url, problem });
  try {
    await addRemote(git, o.folder, o.remote, `${url}.git`);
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
  const pushed = await pushHead(git, o.folder, { remote: o.remote });
  if (pushed.state === "pushed") return made(null);
  const what =
    pushed.state === "failed"
      ? `the project wasn't pushed to it. ${pushed.why}`
      : "pushing the project took too long, so it may still be empty.";
  return made(
    `${name} is on GitHub, but ${what}${/[.!?]$/.test(what) ? "" : "."} To push it, open the project's settings and press Push to GitHub.`,
  );
}

const PER_PAGE = 100;
const PAGES = 5;

/** The account's repositories, last pushed first; `more` when there are others after them. */
export async function listRepositories(
  api: Api,
): Promise<{ repositories: GitHubRepository[]; more: boolean }> {
  const repositories: GitHubRepository[] = [];
  for (let page = 1; page <= PAGES; page++) {
    const path = `/user/repos?sort=pushed&per_page=${PER_PAGE}&page=${page}`;
    const r = answered(await api({ path }));
    const list = r.body as unknown;
    if (r.status !== 200 || !Array.isArray(list)) {
      throw new Error(`GitHub said: ${githubSaid(r.status, r.body)}`);
    }
    for (const v of list as Record<string, unknown>[]) {
      if (typeof v.full_name !== "string") continue;
      const description = typeof v.description === "string" ? v.description : null;
      repositories.push({ name: v.full_name, private: v.private === true, description });
    }
    if (list.length < PER_PAGE) return { repositories, more: false };
  }
  return { repositories, more: true };
}
