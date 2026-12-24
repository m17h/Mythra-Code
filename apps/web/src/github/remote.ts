// How a project's branch and its branch on the remote differ, in words (`git.remote`), and the one push
// (`git.push`) that sends exactly what those words were about. Asked when a screen shows it and after a
// push, never on a timer; nothing is pushed unless the user presses the button.
import type { CallResult } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { useOnce } from "../data/once.ts";
import { type Query, useEngineQuery } from "../project/data.ts";
import { useCapability } from "../thread-about/data.ts";

export type Remote = CallResult<"git.remote">;

const commits = (n: number) => `${n} ${n === 1 ? "commit" : "commits"}`;

/** Where the branch goes, as the user knows it. */
export const placeOf = (r: Remote) => (r.repo ? "GitHub" : (r.remote ?? "a remote"));

export function remoteWords(r: Remote): string {
  if (!r.remote) return "This project isn't on GitHub yet.";
  if (r.problem) return r.problem;
  if (!r.branch) return "The project folder isn't on a branch with a commit.";
  const place = placeOf(r);
  if (!r.tip) return `${r.branch} isn't on ${place} yet.`;
  const mine = `${r.branch} has ${commits(r.ahead)} that ${r.ahead === 1 ? "isn't" : "aren't"} on ${place}`;
  if (r.behind > 0) {
    const theirs = `${place} has ${commits(r.behind)} that ${r.branch} doesn't have here`;
    return r.ahead > 0 ? `${mine}, and ${theirs}. Bring those in first, then push.` : `${theirs}.`;
  }
  return r.ahead > 0 ? `${mine} yet.` : `${place} has everything on ${r.branch}.`;
}

/** Whether a push can send something, and only add to what's there. */
export const canPush = (r: Remote): boolean =>
  r.branch !== null &&
  r.commit !== null &&
  r.remote !== null &&
  r.problem === null &&
  r.behind === 0 &&
  (r.tip === null || r.ahead > 0);

export interface ProjectRemote extends Query<Remote> {
  pushing: boolean;
  allowed: boolean;
  /** Why the last push didn't work. */
  problem: string | null;
  /** Whether signing in to GitHub in Mythra is what's missing. */
  signIn: boolean;
  /** Whether trusting the project is. */
  trust: boolean;
  /** The project was just trusted: look again. */
  trusted: () => void;
  push: () => Promise<boolean>;
}

/** `projectId` null: nothing to ask about yet. */
export function useProjectRemote(projectId: ProjectId | null): ProjectRemote {
  const client = useClient();
  const served = useCapability("remotes");
  const allowed = useCanCall("git.push");
  const query = useEngineQuery("git.remote", served && projectId ? { projectId } : null);
  const { run, busy, error, setError } = useOnce();
  const [untrusted, setUntrusted] = useState(false);
  const { data } = query;
  const { refresh } = query;
  const trusted = () => {
    setUntrusted(false);
    setError(null);
    refresh();
  };
  const push = async () => {
    if (!projectId || !data?.branch || !data.commit || !allowed) return false;
    const { branch, commit, tip } = data;
    const r = await run(() => client.call("git.push", { projectId, branch, commit, tip }));
    // Whatever it said, the words on screen are from before.
    refresh();
    if (r?.result.problem) setError(r.result.problem);
    setUntrusted(r?.result.trust === true);
    return r?.result.state === "pushed";
  };
  return {
    ...query,
    trusted,
    pushing: busy,
    allowed,
    problem: error,
    signIn: data?.signIn === true,
    trust: untrusted || data?.trust === true,
    push,
  };
}
