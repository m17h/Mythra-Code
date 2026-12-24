// The sign-in button right where something needs it: a push, a clone, a pull request. `onSignedIn` runs
// once the user is signed in, so what was refused can be looked at again.
import { useEffect, useRef } from "react";
import { SignInButtons, useGitHub } from "./GitHubSignIn.tsx";
import styles from "./github.module.css";

export function SignInHere({ onSignedIn }: { onSignedIn?: () => void }) {
  const github = useGitHub();
  const state = github.status?.state;
  const before = useRef(state);
  const done = useRef(onSignedIn);
  done.current = onSignedIn;
  useEffect(() => {
    const was = before.current;
    before.current = state;
    if (state === "signedIn" && was !== undefined && was !== "signedIn") done.current?.();
  }, [state]);
  if (!github.served) return null;
  return (
    <span className={styles.signIn}>
      <SignInButtons github={github} />
      {github.problem && (
        <span className={styles.problem} role="alert">
          {github.problem}
        </span>
      )}
    </span>
  );
}
