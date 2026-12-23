// Signing in to GitHub (decisions/0017, 7), for Settings › GitHub and a new project's GitHub row: the
// `github` topic and its calls. The user signs in in their own browser; the engine opens it, waits for
// it to come back and says how it went. Nothing here waits or counts.
import {
  type CallArgs,
  type EntityOf,
  type MythraClient,
  selectGitHubStatus,
} from "@mythra/client";
import { SHELL_COMMANDS } from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { callFailure } from "../settings/data.ts";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";

type Status = EntityOf<"githubStatus">;
type Method = "github.signIn" | "github.cancelSignIn" | "github.signOut";

export function useGitHub(shown = true) {
  const client = useClient();
  const served = useCapability("github");
  const allowed = useCanCall("github.signIn");
  const on = served && shown;
  useEffect(() => (on ? client.subscribe("github").unsubscribe : undefined), [client, on]);
  const status = useSelector(selectGitHubStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function call(method: Method) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    // Asking again while one waits only opens GitHub's page again.
    const stop =
      method === "github.signIn" && status?.state !== "waiting" ? comeBack(client) : undefined;
    try {
      await client.call(method, {} as CallArgs<Method>);
    } catch (err) {
      stop?.();
      setError(callFailure(err));
    } finally {
      setBusy(false);
    }
  }
  return {
    served,
    status: served ? status : null,
    busy,
    allowed,
    /** Why the last call or the last sign-in didn't work. */
    problem: error ?? status?.problem ?? undefined,
    signIn: () => call("github.signIn"),
    cancel: () => call("github.cancelSignIn"),
    signOut: () => call("github.signOut"),
  };
}

/**
 * Brings the desktop app's window to the front once the sign-in that's about to start has worked,
 * wherever in the app the user is by then. Gives a way to stop waiting for it.
 */
function comeBack(client: MythraClient): (() => void) | undefined {
  if (!isTauri()) return undefined;
  const topic = client.subscribe("github");
  let waited = false;
  const off = client.store.subscribe(() => {
    const state = selectGitHubStatus(client.store.getSnapshot())?.state;
    if (state === "waiting") waited = true;
    if (state === "signedIn") invoke(SHELL_COMMANDS.windowShow).catch(() => {});
    if (state === "signedIn" || (waited && state === "signedOut")) stop();
  });
  const stop = () => {
    off();
    topic.unsubscribe();
  };
  return stop;
}

export type GitHub = ReturnType<typeof useGitHub>;

/** What stands between the user and being signed in, in words; null when nothing does. */
export function signInNote(status: Status | null): string | null {
  if (!status) return "Checking your GitHub sign-in…";
  if (status.state === "signedIn") return null;
  if (status.state === "waiting") return "Finish on GitHub's page, then come back here.";
  return status.available
    ? "Your browser opens GitHub, and you sign in there. Mythra never sees your password."
    : "GitHub sign-in isn't set up in this build.";
}

/** Sign in; or, while the browser has GitHub's page, open it again or stop. */
export function SignInButtons({
  github,
  primary,
}: {
  github: GitHub;
  /** It's what the screen is for: the first-run setup's GitHub step. */
  primary?: boolean;
}) {
  const { status, busy } = github;
  const signIn = () => void github.signIn();
  if (!status || status.state === "signedIn") return null;
  if (status.state === "waiting") {
    return (
      <>
        <Button size="sm" variant="ghost" onClick={() => void github.cancel()}>
          Cancel
        </Button>
        <Button size="sm" busy={busy} disabled={!github.allowed} onClick={signIn}>
          Open GitHub again
        </Button>
      </>
    );
  }
  const off = !github.allowed || !status.available;
  return (
    <Button
      size={primary ? "lg" : "sm"}
      variant={primary ? "key" : "default"}
      busy={busy}
      disabled={off}
      onClick={signIn}
    >
      Sign in to GitHub
    </Button>
  );
}
