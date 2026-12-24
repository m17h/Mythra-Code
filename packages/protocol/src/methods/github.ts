// Commands and queries: signing in to GitHub in Mythra (decisions/0017, 7).
import { z } from "zod";
import { GitHubRepository } from "../entities/index.ts";
import { Empty } from "../primitives.ts";
import { command, none, query } from "./define.ts";

export const githubCommands = {
  /**
   * Opens GitHub's page in the browser of the engine's computer, and waits up to 5 minutes for it to
   * come back; how it ended arrives on the `github` topic. While one waits, opens its page again. Does
   * nothing when already signed in. INVALID_STATE in a build without Mythra's OAuth App.
   */
  "github.signIn": command("host", none, Empty, Empty),
  /** Stops a sign-in that waits for the browser. Does nothing when there's none. */
  "github.cancelSignIn": command("host", none, Empty, Empty),
  /** Deletes the token from the OS keychain, and asks GitHub once to end it. */
  "github.signOut": command("host", none, Empty, Empty),
  /** Stops the clone that runs (`project.clone`), which then fails. Does nothing when there's none. */
  "github.cancelClone": command("host", none, Empty, Empty),
} as const;

export const githubQueries = {
  /**
   * Who a new project's commits would be made as now: the user's `own` Git name and email, the
   * `github` account Mythra is signed in to, or `none` (then it starts without a first commit).
   */
  "github.status": query(Empty, z.object({ identity: z.enum(["own", "github", "none"]) })),
  /**
   * The repositories the signed-in account can reach, last pushed first. `more`: there are others.
   * INVALID_STATE when Mythra isn't signed in.
   */
  "github.repositories": query(
    Empty,
    z.object({ repositories: z.array(GitHubRepository), more: z.boolean() }),
  ),
} as const;
