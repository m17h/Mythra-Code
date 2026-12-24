// Mythra's sign-in to GitHub (decisions/0017, 7): the page in the user's browser, the token in the OS
// keychain, and what runs on it: the engine's Git commands to GitHub, pull requests, a project's
// repository, cloning one, and the identity for a new project's commits. The token stays in this feature and
// in the environment of one Git command at a time (GIT-036). It never reaches a status, an event, a
// receipt, a log line or an error. Nothing here retries by itself: a token GitHub refuses signs
// Mythra out, with the reason.
import type { engine } from "@mythra/core";
import type { Git, GitIdentity } from "@mythra/git";
import type { GitHubStatus, ProjectGitHub } from "@mythra/protocol";
import type { SecretBackend } from "@mythra/voice";
import { decodeSignIn, encodeSignIn, identityOf, type SignIn, whoAmI } from "../github/account.ts";
import { browserSignIn } from "../github/browser-flow.ts";
import { GITHUB, type GitHubSite } from "../github/http.ts";
import type { OAuthApp } from "../github/oauth-app.ts";
import { Repositories } from "../github/repositories.ts";
import { listRepositories, makeRepository, OFFLINE } from "../github/repository.ts";
import { exchangeCode, type Grant, refreshTokens, revokeToken } from "../github/tokens.ts";
import { type Attached, invalidState, type Tx, unsupported } from "./base.ts";
import { hostPlatform, nodeLauncher, urlLaunch } from "./host-open.ts";
import { toEngineError } from "./voice.ts";

export interface GitHubDeps {
  /** The keychain entry `github-token`. */
  backend: SecretBackend;
  /** Mythra's OAuth App; null: signing in is off. */
  app: OAuthApp | null;
  /** Tests and the UI harness point these at a stand-in. */
  site?: GitHubSite | undefined;
  open?: ((url: string) => Promise<void>) | undefined;
  /** How long a sign-in waits for the browser. */
  limitMs?: number | undefined;
}

/** A sign-in the user hasn't finished. */
interface Flow {
  stop: AbortController;
  /** GitHub's page for it, once it's open. */
  url: string | null;
}

const openInBrowser = (url: string) => nodeLauncher(urlLaunch(url, hostPlatform()));

const NOT_SET_UP = "GitHub sign-in isn't set up in this build.";
const NOT_SIGNED_IN = "Mythra isn't signed in to GitHub. Sign in under Settings › GitHub.";
const ENDED = "GitHub no longer accepts this sign-in, so Mythra signed out. Sign in again.";
const CANCELLED = "The sign-in was cancelled in Mythra Code.";
const UNREADABLE = "Mythra couldn't read its GitHub sign-in from this computer's keychain.";

/** A token this close to its end is renewed first: a repository and its push take up to 2 minutes. */
const RENEW_BEFORE_MS = 10 * 60_000;
/** How often opening the topic asks GitHub whether it still takes the token. */
const CHECK_EVERY_MS = 10 * 60_000;

export class GitHubFeature {
  readonly #a: Attached;
  readonly #o: GitHubDeps;
  readonly #site: GitHubSite;
  /** Undefined until the keychain was read. */
  #signIn: SignIn | null | undefined;
  #reading: Promise<SignIn | null> | null = null;
  #renewing: Promise<SignIn | string> | null = null;
  #flow: Flow | null = null;
  #problem: string | null = null;
  #checkedAt = 0;
  #closed = false;
  /** Pull requests, clones and signed-in Git commands. */
  readonly repositories: Repositories;

  constructor(a: Attached, git: Git, privateDir: string, o: GitHubDeps) {
    this.#a = a;
    this.#o = o;
    this.#site = o.site ?? GITHUB;
    this.repositories = new Repositories({
      git,
      privateDir,
      site: this.#site,
      canSignIn: o.app !== null,
      session: {
        read: () => this.#read(),
        usable: () => this.#usable(),
        renewed: (s) => this.#renewed(s),
        asking: (s, ask) => this.#asking(s, ask),
      },
      changed: () => {
        if (!this.#closed) void this.#publish();
      },
    });
  }

  async topic(): Promise<engine.FeatureTopicRead> {
    await this.#read();
    void this.#check();
    return { snapshot: { status: this.#status() }, interest: ["github"] };
  }

  async command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    switch (call.method) {
      case "github.signIn":
        await this.#start(tx);
        break;
      case "github.cancelSignIn":
        this.#stopFlow();
        break;
      case "github.signOut":
        await this.#signOut(tx);
        break;
      case "github.cancelClone":
        this.repositories.stopClone();
        break;
      default:
        throw unsupported(call.method);
    }
    this.#change(tx);
    return {};
  }

  async query(method: string): Promise<unknown> {
    if (method !== "github.repositories") throw unsupported(method);
    if (!(await this.#read())) throw invalidState("signedOut", this.#problem ?? NOT_SIGNED_IN);
    try {
      return await listRepositories(this.repositories.api);
    } catch (err) {
      throw invalidState("unavailable", (err as Error).message);
    }
  }

  async #start(tx: Tx): Promise<void> {
    const { app } = this.#o;
    if (!app) throw invalidState("notSetUp", NOT_SET_UP);
    const url = this.#flow?.url;
    // The tab was closed, or it opened behind something.
    if (url) {
      const failed = (err: unknown) => this.#a.log("opening GitHub's page again failed", err);
      tx.afterCommit(() => void this.#open(url).catch(failed));
    }
    if (this.#flow || (await this.#read())) return;
    const flow: Flow = { stop: new AbortController(), url: null };
    this.#flow = flow;
    this.#problem = null;
    tx.afterCommit(() => void this.#run(flow, app));
  }

  async #signOut(tx: Tx): Promise<void> {
    const s = await this.#read();
    try {
      await this.#o.backend.remove();
    } catch (err) {
      throw toEngineError(err);
    }
    this.#stopFlow();
    this.#signIn = null;
    this.#problem = null;
    const { app } = this.#o;
    if (s && app) tx.afterCommit(() => void revokeToken(this.#site, app, s.token));
  }

  async identity(): Promise<GitIdentity | null> {
    const s = await this.#read();
    return s ? identityOf(s.account) : null;
  }

  async makeRepository(e: {
    folder: string;
    name: string;
    private: boolean;
    remote: string;
    committed: boolean;
  }): Promise<ProjectGitHub> {
    const s = await this.#usable();
    if (typeof s === "string") return { state: "notCreated", url: null, problem: s };
    // Refused with a 401, GitHub made nothing, so asking once more with a new token is safe.
    const r = await this.#asking(s, (now) =>
      makeRepository(this.repositories.git, this.#site, now, e),
    );
    if (typeof r === "string") return { state: "notCreated", url: null, problem: r };
    const { rejected: _, ...made } = r;
    return made;
  }

  /** What waits for the user, or for GitHub, keeps the engine from idling; both have a time limit. */
  activeWork(): number {
    return (this.#flow ? 1 : 0) + (this.repositories.cloning ? 1 : 0);
  }

  close(): void {
    this.#closed = true;
    this.#stopFlow();
    this.repositories.stopClone();
  }

  #status(): GitHubStatus {
    const s = this.#signIn;
    const { cloning } = this.repositories;
    return {
      state: this.#flow ? "waiting" : s ? "signedIn" : "signedOut",
      available: this.#o.app !== null,
      account: s && !this.#flow ? { login: s.account.login, name: s.account.name } : null,
      problem: this.#problem,
      ...(cloning ? { clone: cloning } : {}),
    };
  }

  #change(tx: Tx): void {
    const ref = { type: "githubStatus" as const, id: this.#a.host.hostId };
    tx.change({ op: "upsert", ref, value: this.#status() }, ["github"]);
  }

  async #publish(): Promise<void> {
    await this.#a
      .write((tx) => this.#change(tx))
      .catch((err) => this.#a.log("publishing the GitHub sign-in failed", err));
  }

  #stopFlow(): void {
    this.#flow?.stop.abort();
    this.#flow = null;
  }

  /** The sign-in the keychain has; read once, and again after it couldn't be read. */
  async #read(): Promise<SignIn | null> {
    if (this.#signIn !== undefined) return this.#signIn;
    this.#reading ??= this.#o.backend.read().then(decodeSignIn);
    try {
      const read = await this.#reading;
      if (this.#signIn === undefined) this.#signIn = read;
      if (this.#problem === UNREADABLE) this.#problem = null;
      return this.#signIn;
    } catch (err) {
      this.#a.log("reading the GitHub sign-in failed", err);
      this.#problem = UNREADABLE;
      return null;
    } finally {
      this.#reading = null;
    }
  }

  /** Keeps `next` in the keychain, unless the user signed out while it was being written. */
  async #keep(next: SignIn): Promise<void> {
    await this.#o.backend.write(encodeSignIn(next));
    if (this.#signIn === null) await this.#o.backend.remove();
  }

  #open(url: string): Promise<void> {
    return (this.#o.open ?? openInBrowser)(url);
  }

  async #run(flow: Flow, app: OAuthApp): Promise<void> {
    let problem: string | null;
    try {
      problem = await browserSignIn({
        web: this.#site.web,
        clientId: app.clientId,
        signal: flow.stop.signal,
        limitMs: this.#o.limitMs,
        open: (url) => {
          flow.url = url;
          return this.#open(url);
        },
        complete: (grant) => this.#complete(flow, app, grant),
      });
    } catch (err) {
      this.#a.log("the GitHub sign-in failed", err);
      problem = "Mythra couldn't wait for your browser's answer. Try again.";
    }
    // Cancelled, or replaced by a later one: that already said so.
    if (this.#flow !== flow) return;
    this.#flow = null;
    this.#problem = problem;
    await this.#publish();
  }

  /** From GitHub's code to a sign-in in the keychain; why it didn't work, or null. */
  async #complete(flow: Flow, app: OAuthApp, grant: Grant): Promise<string | null> {
    const got = await exchangeCode(this.#site, app, grant);
    if (got.kind === "offline") return OFFLINE;
    if (got.kind === "refused") return `GitHub refused the sign-in (${got.error}).`;
    const who = await whoAmI(this.#site.api, got.tokens.token);
    if (who.kind !== "account") return "GitHub didn't say which account this is. Sign in again.";
    const cancelled = async () => {
      await revokeToken(this.#site, app, got.tokens.token);
      return CANCELLED;
    };
    if (this.#flow !== flow) return cancelled();
    const next: SignIn = { ...got.tokens, account: who.account };
    try {
      await this.#o.backend.write(encodeSignIn(next));
      if (this.#flow !== flow) {
        // Cancelled while it was being kept.
        await this.#o.backend.remove();
        return await cancelled();
      }
    } catch (err) {
      this.#a.log("keeping the GitHub sign-in failed", err);
      return "Mythra couldn't keep the sign-in in this computer's keychain.";
    }
    this.#signIn = next;
    this.#checkedAt = Date.now();
    return null;
  }

  /** A sign-in whose token works for a while yet, or why there's none. */
  async #usable(): Promise<SignIn | string> {
    const s = await this.#read();
    if (!s) return this.#problem ?? NOT_SIGNED_IN;
    if (s.expiresAt === null || s.expiresAt - Date.now() > RENEW_BEFORE_MS) return s;
    return this.#renewed(s);
  }

  /**
   * Runs a request to GitHub. When it refuses the token, renews that and asks once more, never a third
   * time; a second refusal signs Mythra out. Gives the answer, or why there's none.
   */
  async #asking<T extends { rejected?: true }>(
    s: SignIn,
    ask: (s: SignIn) => Promise<T>,
  ): Promise<T | string> {
    const first = await ask(s);
    if (!first.rejected) return first;
    const next = await this.#renewed(s);
    if (typeof next === "string") return next;
    const second = await ask(next);
    if (!second.rejected) return second;
    await this.#end(next);
    return ENDED;
  }

  /** The sign-in after `s`, or why there's none. */
  async #renewed(s: SignIn): Promise<SignIn | string> {
    if (this.#signIn !== s) return this.#signIn ?? NOT_SIGNED_IN;
    // One at a time: GitHub takes each refresh token once.
    this.#renewing ??= this.#renew(s).finally(() => {
      this.#renewing = null;
    });
    return this.#renewing;
  }

  // quirk: GIT-038
  async #renew(s: SignIn): Promise<SignIn | string> {
    const { app } = this.#o;
    if (!s.refreshToken || (s.refreshExpiresAt ?? Number.POSITIVE_INFINITY) <= Date.now()) {
      await this.#end(s);
      return ENDED;
    }
    if (!app) return NOT_SET_UP;
    const r = await refreshTokens(this.#site, app, s.refreshToken);
    if (this.#signIn !== s) return NOT_SIGNED_IN;
    if (r.kind === "offline") return OFFLINE;
    if (r.kind === "refused") {
      // Anything else is about the app, not this sign-in.
      if (r.error !== "bad_refresh_token") return `GitHub didn't renew the sign-in (${r.error}).`;
      await this.#end(s);
      return ENDED;
    }
    const next: SignIn = { ...r.tokens, account: s.account };
    this.#signIn = next;
    // The new tokens work now even if they can't be kept; the next start then asks to sign in again.
    await this.#keep(next).catch((err) => this.#a.log("keeping the GitHub sign-in failed", err));
    return next;
  }

  /** Asks GitHub whether it still takes the token, and who it belongs to now. */
  async #check(): Promise<void> {
    if (!this.#signIn || Date.now() - this.#checkedAt < CHECK_EVERY_MS) return;
    this.#checkedAt = Date.now();
    try {
      const s = await this.#usable();
      if (typeof s === "string") return;
      const who = await this.#asking(s, async (now) => {
        const said = await whoAmI(this.#site.api, now.token);
        return { said, ...(said.kind === "rejected" ? { rejected: true as const } : {}) };
      });
      const now = this.#signIn;
      if (!now || typeof who === "string" || who.said.kind !== "account") return;
      if (JSON.stringify(who.said.account) === JSON.stringify(now.account)) return;
      const next: SignIn = { ...now, account: who.said.account };
      this.#signIn = next;
      await this.#keep(next);
      await this.#publish();
    } catch (err) {
      this.#a.log("checking the GitHub sign-in failed", err);
    }
  }

  /** GitHub refused `s`: signed out here too, with the reason. Never tried again. */
  async #end(s: SignIn): Promise<void> {
    if (this.#signIn !== s) return;
    this.#signIn = null;
    this.#problem = ENDED;
    await this.#o.backend
      .remove()
      .catch((err) => this.#a.log("deleting the GitHub sign-in failed", err));
    await this.#publish();
  }
}
