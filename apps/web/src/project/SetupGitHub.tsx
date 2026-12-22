// "Make a private repository on GitHub" for a new folder (decisions/0017, F1). Off by default. The
// engine says whether the user's GitHub CLI can do it; the repository's name follows the project's
// until the user types one of their own.
import type { CallResult } from "@mythra/client";
import { repoNameProblem, suggestRepoName } from "@mythra/protocol";
import { useState } from "react";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { useEngineQuery } from "./data.ts";
import { Group, Problem, parts, Row, Rows, Switch } from "./parts.tsx";

/** What became of the repository, as the engine said. */
export type GitHubResult = NonNullable<CallResult<"project.create">["result"]["github"]>;

const LABEL = "Make a private repository on GitHub";

export function useGitHubRepo(projectName: string, shown: boolean) {
  const status = useEngineQuery("github.status", shown ? {} : null);
  const [wanted, setWanted] = useState(false);
  /** What the user typed; null while the name follows the project's. */
  const [typed, setTyped] = useState<string | null>(null);
  const state = status.error ? "error" : status.data?.state;
  const on = wanted && state === "ready";
  const name = typed ?? suggestRepoName(projectName);
  const problem = on ? repoNameProblem(name) : null;
  return {
    state,
    checking: status.loading,
    recheck: status.refresh,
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

const code = (text: string) => <code className={parts.mono}>{text}</code>;

function why(state: string | undefined) {
  switch (state) {
    case "ready":
      return "On your account, connected to this folder. Only you can see it.";
    case "missing":
      return "This needs the GitHub CLI. Install it from cli.github.com, then restart Mythra.";
    case "signedOut":
      return <>The GitHub CLI isn't signed in. Run {code("gh auth login")} in a terminal.</>;
    case undefined:
      return "Checking your GitHub sign-in…";
    default:
      return "Mythra couldn't check your GitHub sign-in. Check your internet connection.";
  }
}

export function GitHubRepoFields({ repo }: { repo: ReturnType<typeof useGitHubRepo> }) {
  const ready = repo.state === "ready";
  return (
    <>
      <Rows>
        <Row title={LABEL} desc={why(repo.state)}>
          {repo.state && !ready && (
            <Button size="sm" variant="ghost" busy={repo.checking} onClick={repo.recheck}>
              Check again
            </Button>
          )}
          <Switch on={repo.on} label={LABEL} disabled={!ready} onChange={repo.setOn} />
        </Row>
      </Rows>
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

/** Said at the top of the new project's Folder step when its repository didn't work out. */
export function GitHubOutcome({ outcome }: { outcome: GitHubResult }) {
  if (!outcome.problem) return null;
  const title =
    outcome.state === "created"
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
