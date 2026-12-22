// Mythra's own sign-in to GitHub (decisions/0017, 7). The token never leaves the engine: this is all
// a client learns about it.
import { z } from "zod";

export const GitHubStatus = z.object({
  /** `waiting`: GitHub's page is open in the user's browser, and the engine waits for it to come back. */
  state: z.enum(["signedOut", "waiting", "signedIn"]),
  /** False in a build without Mythra's GitHub OAuth App: signing in can't work there. */
  available: z.boolean(),
  /** While signed in. */
  account: z.object({ login: z.string(), name: z.string().nullable() }).nullable(),
  /** Why the last sign-in didn't work, or why it ended by itself, as a sentence to show. */
  problem: z.string().nullable(),
});
export type GitHubStatus = z.infer<typeof GitHubStatus>;
