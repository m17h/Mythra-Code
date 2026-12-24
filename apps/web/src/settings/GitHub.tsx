// Settings › GitHub (decisions/0017, 7): the account Mythra uses for everything on GitHub. The
// engine keeps the sign-in in the OS keychain and says only who it is.
import { useState } from "react";
import { SignInButtons, signInNote, useGitHub } from "../github/GitHubSignIn.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Group, Problem, Row, SectionHead, StatusLine } from "./parts.tsx";

export function GitHub() {
  const github = useGitHub();
  const { status, problem } = github;
  const [leaving, setLeaving] = useState(false);
  const account = status?.account;
  const signOut = async () => {
    await github.signOut();
    setLeaving(false);
  };
  return (
    <>
      <SectionHead
        title="GitHub"
        sub="Sign in once, and Mythra can clone, push, publish projects, and open and merge pull requests for you."
      />
      <Group title="Account">
        {!github.served ? (
          <Row title="Not available" desc="This engine can't sign in to GitHub." disabled />
        ) : account ? (
          <Row
            title={account.name ?? account.login}
            desc={
              <>
                <StatusLine ok>Signed in as @{account.login}</StatusLine>
                <Problem>{problem}</Problem>
              </>
            }
          >
            <Button size="sm" onClick={() => setLeaving(true)}>
              Sign out
            </Button>
          </Row>
        ) : (
          <Row
            title={status?.state === "waiting" ? "Waiting for your browser" : "Not signed in"}
            desc={
              <>
                {signInNote(status)}
                <Problem>{problem}</Problem>
              </>
            }
          >
            <SignInButtons github={github} />
          </Row>
        )}
      </Group>
      {github.served && (
        <Group title="What it's for">
          <Row
            title="Repositories"
            desc="GitHub has no smaller permission for private repositories, so it asks you for access to all of yours, and to their workflow files. Mythra makes, clones and pushes to only the ones you ask for, when you ask."
          />
          <Row
            title="Name and email for commits"
            desc="If Git has none on this computer, projects Mythra makes use your GitHub name and GitHub's no-reply address, in that project only. Repositories you already have are never changed."
          />
          <Row
            title="Pull requests"
            desc="Landing a thread as a pull request opens it as you, and Merge pull request merges it. You don't need the GitHub CLI."
          />
        </Group>
      )}
      <Dialog
        alert
        open={leaving}
        onClose={() => setLeaving(false)}
        title="Sign out of GitHub?"
        description="Mythra deletes its sign-in from this computer and tells GitHub to end it. Your projects and repositories stay as they are."
        actions={
          <>
            <Button data-autofocus="" onClick={() => setLeaving(false)}>
              Stay signed in
            </Button>
            <Button negative busy={github.busy} onClick={() => void signOut()}>
              Sign out
            </Button>
          </>
        }
      />
    </>
  );
}
