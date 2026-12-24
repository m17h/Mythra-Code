// What Mythra does with the user's repositories once it's signed in to GitHub: signs the engine's Git
// commands in, asks the REST API, says who can open pull requests where, and clones. The sign-in itself
// (the keychain, renewing, its end) is the feature's (features/github.ts).
import type { engine } from "@mythra/core";
import {
  cloneRepository,
  GhError,
  type Git,
  GitError,
  type GitHubAccess,
  type GitHubRepo,
  withGitHub,
  withTrust,
} from "@mythra/git";
import { type CloneProgress, cloneSource } from "@mythra/protocol";
import { type SignIn, whoAmI } from "./account.ts";
import { ask, type GitHubSite } from "./http.ts";
import { type Api, answered, githubSaid, repoPath, restPullRequests } from "./pulls.ts";

/** The sign-in, as the feature keeps it. */
export interface Session {
  /** What there is now, once the keychain was read. */
  read(): Promise<SignIn | null>;
  /** One whose token works for a while yet, or why there's none. */
  usable(): Promise<SignIn | string>;
  /** The one after `s`, or why there's none. */
  renewed(s: SignIn): Promise<SignIn | string>;
  /** Runs a request, once more with a renewed token when GitHub refused the first. */
  asking<T extends { rejected?: true }>(
    s: SignIn,
    ask: (s: SignIn) => Promise<T>,
  ): Promise<T | string>;
}

/** How often a clone's percentage is published. */
const PROGRESS_EVERY_MS = 500;

export class Repositories {
  readonly #site: GitHubSite;
  readonly #session: Session;
  readonly #canSignIn: boolean;
  readonly #changed: () => void;
  #clone: { stop: AbortController; progress: CloneProgress } | null = null;
  /** For the engine's Git commands (`withGitHub`). */
  readonly access: GitHubAccess;
  readonly git: Git;

  constructor(o: {
    git: Git;
    site: GitHubSite;
    session: Session;
    /** For the private repositories of network commands. */
    privateDir: string;
    canSignIn: boolean;
    /** The clone's progress changed. */
    changed: () => void;
  }) {
    this.#site = o.site;
    this.#session = o.session;
    this.#canSignIn = o.canSignIn;
    this.#changed = o.changed;
    this.access = {
      site: o.site.web,
      token: () => this.#token(),
      renew: (token) => this.#renew(token),
    };
    // It clones, and pushes to a repository just made: neither needs a folder's own Git settings.
    const trust = { trusts: async () => false, dir: o.privateDir };
    this.git = withTrust(withGitHub(o.git, this.access), trust);
  }

  get cloning(): CloneProgress | null {
    return this.#clone?.progress ?? null;
  }

  stopClone(): void {
    this.#clone?.stop.abort();
  }

  /** One request to GitHub's API as the signed-in account. */
  readonly api: Api = async ({ path, ...o }) => {
    const s = await this.#session.usable();
    const r =
      typeof s === "string"
        ? s
        : await this.#session.asking(s, async ({ token }) => {
            const reply = await ask({ ...o, url: `${this.#site.api}${path}`, token });
            const rejected = reply.kind === "reply" && reply.status === 401;
            return { reply, ...(rejected ? { rejected: true as const } : {}) };
          });
    if (typeof r !== "string") return r.reply;
    throw new GhError((await this.#session.read()) ? "failed" : "signIn", r);
  };

  /** Pull requests in `repo`, when the account can push there; null when it's on another host. */
  async pullRequests(repo: GitHubRepo): Promise<engine.GitHubPulls | null> {
    if (repo.host !== new URL(this.#site.web).host) return null;
    const signedOut = { state: "signedOut" as const, canSignIn: this.#canSignIn };
    const s = await this.#session.read();
    if (!s) return signedOut;
    const refused = (reason: string) => ({ state: "refused" as const, reason });
    const name = `${repo.owner}/${repo.name}`;
    const who = `@${s.account.login}`;
    try {
      const r = answered(await this.api({ path: repoPath(repo) }));
      const { permissions } = r.body as { permissions?: { push?: unknown } };
      if (r.status === 200) {
        return permissions?.push === true
          ? { state: "ready", pulls: restPullRequests(this.api) }
          : refused(`${who} can't push to ${name} on GitHub.`);
      }
      if (r.status === 404) return refused(`${who} can't see ${name} on GitHub.`);
      return refused(`GitHub said: ${githubSaid(r.status, r.body)}`);
    } catch (err) {
      if (err instanceof GhError && err.code === "signIn") return signedOut;
      return refused((err as Error).message);
    }
  }

  /** Clones `source` into the empty folder `target`; gives what's missing in it, or null. */
  async clone(e: { source: string; target: string }): Promise<string | null> {
    if (this.#clone) throw new GitError("invalid", "Another repository is being cloned.");
    const from = cloneSource(e.source, this.#site.web);
    if (!from) {
      const how = "That isn't a repository. Use owner/name, or its address on GitHub.";
      throw new GitError("invalid", how);
    }
    const start: CloneProgress = { name: from.name, step: "connecting", percent: null };
    const job = { stop: new AbortController(), progress: start };
    this.#clone = job;
    this.#changed();
    let shown = 0;
    try {
      const { lfsProblem } = await cloneRepository(this.git, {
        url: from.url,
        target: e.target,
        signal: job.stop.signal,
        onProgress: (p) => {
          const step = p.step !== job.progress.step;
          job.progress = { name: from.name, ...p };
          if (!step && Date.now() - shown < PROGRESS_EVERY_MS) return;
          shown = Date.now();
          this.#changed();
        },
      });
      return lfsProblem;
    } finally {
      this.#clone = null;
      this.#changed();
    }
  }

  async #token(): Promise<string | null> {
    const s = await this.#session.usable();
    if (typeof s !== "string") return s.token;
    // It couldn't be renewed ahead of time (no connection, say): it still works until it ends.
    const kept = await this.#session.read();
    return kept && (kept.expiresAt ?? Number.POSITIVE_INFINITY) > Date.now() ? kept.token : null;
  }

  async #renew(token: string): Promise<string | null> {
    const s = await this.#session.read();
    if (!s) return null;
    if (s.token !== token) return s.token;
    // Git says "authentication failed" for more than an ended token, and renewing may sign out.
    if ((await whoAmI(this.#site.api, token)).kind !== "rejected") return null;
    const next = await this.#session.renewed(s);
    return typeof next === "string" ? null : next.token;
  }
}
