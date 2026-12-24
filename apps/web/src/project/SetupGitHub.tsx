// "Make a private repository on GitHub" for a new folder (decisions/0017, F1 and F7). Off by default.
// It runs on Mythra's own sign-in to GitHub, offered here when there's none; the repository's name
// follows the project's until the user types one of their own.
import type { CallResult } from "@mythra/client";
import { repoNameProblem, suggestRepoName } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { SignInButtons, signInNote, useGitHub } from "../github/GitHubSignIn.tsx";
import { TextField } from "../ui/Field.tsx";
import { Switch } from "../ui/Switch.tsx";
import { useEngineQuery } from "./data.ts";
import layer from "./Layer.module.css";
import { Group, Problem, Row, Rows } from "./parts.tsx";

/** What became of the repository made for a new project, or what's missing in one just cloned. */
export type GitHubResult =
  | NonNullable<CallResult<"project.create">["result"]["github"]>
  | { state: "cloned"; problem: string };

const LABEL = "Make a private repository on GitHub";

export function useGitHubRepo(projectName: string, shown: boolean) {
  const github = useGitHub(shown);
  const signedIn = github.status?.state === "signedIn";
  const [wanted, setWanted] = useState(false);
  /** What the user typed; null while the name follows the project's. */
  const [typed, setTyped] = useState<string | null>(null);
  const on = wanted && signedIn;
  const name = typed ?? suggestRepoName(projectName);
  const problem = on ? repoNameProblem(name) : null;
  return {
    github,
    signedIn,
    on,
    setOn: setWanted,
    name,
    setName: setTyped,
    follows: typed === null,
    problem,
    /** Nothing to complain about before there's a name to work from. */
    shownProblem: typed !== null || projectName !== "" ? problem : null,
  };
}

export function GitHubRepoFields({ repo }: { repo: ReturnType<typeof useGitHubRepo> }) {
  const { github, signedIn } = repo;
  const { status } = github;
  if (!github.served) return null;
  const why = signedIn
    ? `On @${status?.account?.login}, connected to this folder. Only you can see it.`
    : signInNote(status);
  return (
    <>
      <div>
        <Rows>
          <Row title={LABEL} desc={why}>
            {signedIn ? (
              <Switch checked={repo.on} label={LABEL} onChange={repo.setOn} />
            ) : (
              <SignInButtons github={github} />
            )}
          </Row>
        </Rows>
        {github.problem && <Problem text={github.problem} />}
        {status && <CommitName signedIn={signedIn} canSignIn={status.available} />}
      </div>
      {repo.on && (
        <TextField
          label="Repository name"
          placeholder="my-app"
          value={repo.name}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => repo.setName(e.target.value)}
          error={repo.shownProblem ?? undefined}
          hint={repo.follows ? "Follows the folder's name until you change it." : undefined}
        />
      )}
    </>
  );
}

/** Who the project's commits will be from, when Git itself has no name and email for them. */
function CommitName({ signedIn, canSignIn }: { signedIn: boolean; canSignIn: boolean }) {
  const { data, refresh } = useEngineQuery("github.status", {});
  // biome-ignore lint/correctness/useExhaustiveDependencies: signing in or out changes the answer
  useEffect(refresh, [signedIn, refresh]);
  const text =
    data?.identity === "github" && signedIn
      ? "Git has no name and email on this computer, so this project's commits use your GitHub name and GitHub's no-reply address."
      : data?.identity === "none" && !signedIn && canSignIn
        ? "Git has no name and email on this computer, so the project can't get its first commit. Sign in to GitHub and Mythra uses your GitHub name for it."
        : null;
  return text && <p className={layer.note}>{text}</p>;
}

/** Said at the top of the new project's Folder step when its repository didn't work out. */
export function GitHubOutcome({ outcome }: { outcome: GitHubResult }) {
  if (!outcome.problem) return null;
  const title =
    outcome.state === "cloned"
      ? "Your project is ready, but its large files are missing"
      : outcome.state === "created"
        ? "Your project is ready, but its GitHub repository isn't set up yet"
        : outcome.state === "notCreated"
          ? "Your project is ready, but the GitHub repository wasn't made"
          : "Your project is ready, but its GitHub repository may be missing";
  return (
    <Group title={title}>
      <Problem text={outcome.problem} />
    </Group>
  );
}
