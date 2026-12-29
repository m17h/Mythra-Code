// Under a turn its provider ended because it refused the sign-in, or found none (U2): "Sign in", for
// the account the turn ran on. It only signs in: the message that failed is never sent again by
// itself, and once the sign-in went through this says so. A turn a key paid for has no sign-in to fix.
import { MAIN } from "../composer/accounts.ts";
import { useProviders, useSelector } from "../data/hooks.ts";
import { StatusLine } from "../settings/parts.tsx";
import { lastRun, signInName, useSignIn } from "../signin/signin.ts";
import { Button } from "../ui/Button.tsx";
import { useIsLatest } from "./LimitOffer.tsx";
import type { Turn } from "./rows.ts";
import styles from "./timeline.module.css";

export function SignInOffer({ turn }: { turn: Turn }) {
  const { providers } = useProviders();
  const thread = useSelector((s) => s.entities.thread.get(turn.threadId));
  const latest = useIsLatest(turn);
  const provider = providers.get(turn.binding.provider);
  const { offered, allowed, signIn } = useSignIn(provider);
  if (!provider || !offered || turn.binding.billing === "apiKey") return null;
  if (thread?.state !== "open" || thread.activeTurnId || !latest) return null;
  const account = turn.binding.account ?? MAIN;
  const run = lastRun(provider, account);
  const since = run?.state === "done" && (run.endedAt ?? "") > (turn.endedAt ?? "");
  return (
    <div className={styles.offer} data-share="skip">
      {since ? (
        <>
          <StatusLine ok>Signed in{run.who ? ` as ${run.who}` : ""}</StatusLine>
          <p className={styles.offerText}>
            Nothing was sent again. Send your message when you're ready.
          </p>
        </>
      ) : (
        <>
          <p className={styles.offerText}>
            {signInName(provider, account)} needs you to sign in again. Your message won't be sent
            again by itself.
          </p>
          <div className={styles.offerActions}>
            <Button size="sm" variant="key" disabled={!allowed} onClick={() => signIn(account)}>
              Sign in
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
