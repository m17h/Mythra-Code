// GitHub, for those who want it: the sign-in is Settings › GitHub's (github/GitHubSignIn.tsx).
import { SignInButtons, signInNote, useGitHub } from "../github/GitHubSignIn.tsx";
import { Problem, StatusLine } from "../settings/parts.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useFlow } from "./flow.ts";
import styles from "./Onboarding.module.css";
import { Actions, Head } from "./parts.tsx";

export function GitHubStep({ current }: { current: boolean }) {
  const { next } = useFlow();
  const github = useGitHub();
  const { status, problem } = github;
  const account = status?.account;
  return (
    <div className={styles.inner}>
      <Head
        title={account ? "GitHub is connected" : "Connect GitHub"}
        lead={
          account
            ? "When you make a new project, one switch gives it a private repository."
            : "Optional. Signed in, one switch gives a new project a private repository of its own."
        }
      />
      <section className={styles.card} aria-label="GitHub account">
        <div className={styles.pair} aria-hidden="true">
          <span className={styles.end}>
            <Icon name="folder" size={16} />
            my-app
          </span>
          <span className={styles.wire} data-on={account ? "" : undefined}>
            <Icon key={account ? "on" : "off"} name={account ? "check" : "arrow-right"} size={14} />
          </span>
          <span className={styles.end}>
            <Icon name="fork" size={16} />
            {account?.login ?? "you"}/my-app
            <small>Private</small>
          </span>
        </div>
        <div className={styles.signIn}>
          {account ? (
            <StatusLine ok>Signed in as @{account.login}</StatusLine>
          ) : (
            <>
              <div className={styles.signInButtons}>
                <SignInButtons github={github} primary />
              </div>
              <p className={styles.quiet}>{signInNote(status)}</p>
            </>
          )}
          <Problem>{problem}</Problem>
        </div>
      </section>
      <Actions current={current}>
        <Button
          variant={account ? "key" : "default"}
          size="lg"
          data-primary={account ? "" : undefined}
          onClick={next}
        >
          {account ? "Continue" : "Skip for now"}
        </Button>
      </Actions>
    </div>
  );
}
