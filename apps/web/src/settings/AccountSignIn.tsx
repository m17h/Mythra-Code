// Signing an extra account in (M3.38, decisions/0013). `accounts.signIn` runs the provider's own
// login in a terminal, inside the account's folder; the user finishes it on the provider's page, so
// Mythra never sees a password, and it's never an API-key login. The dialog follows the account's
// state on the providers topic and says who it's signed in as once the engine has detected it.
// Closing the dialog ends a login that is still running (`terminal.close`).
import type { EntityOf } from "@mythra/client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useClient, useSelector } from "../data/hooks.ts";
import { disposeHost, useTerminalHost } from "../drawer/terminalHost.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./AccountSignIn.module.css";
import { callFailure } from "./data.ts";
import { Problem, StatusLine } from "./parts.tsx";

type Provider = EntityOf<"provider">;
interface Login {
  terminalId: string;
  outputId: string;
}

function Screen({ login }: { login: Login }) {
  const client = useClient();
  const box = useRef<HTMLDivElement>(null);
  const host = useTerminalHost(client, { id: login.terminalId, outputId: login.outputId, cwd: "" });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !host) return;
    host.attach(el);
    const ro = new ResizeObserver(() => host.fit());
    ro.observe(el);
    host.term.focus();
    return () => ro.disconnect();
  }, [host]);
  return <div ref={box} className={styles.term} />;
}

export function AccountSignIn({
  provider,
  accountId,
  onClose,
}: {
  provider: Provider;
  /** The account to sign in; null: the dialog is closed. */
  accountId: string | null;
  onClose: () => void;
}) {
  const client = useClient();
  const [login, setLogin] = useState<Login | null>(null);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const account = provider.accounts?.find((a) => a.id === accountId);
  const ended = useSelector((s) =>
    login ? s.outputs.get(login.outputId)?.info?.ended === true : false,
  );
  const providerId = provider.id;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` starts the login again
  useEffect(() => {
    if (!accountId || providerId === "unknown") return;
    let live = true;
    let started: Login | null = null;
    setLogin(null);
    setError(undefined);
    client.call("accounts.signIn", { provider: providerId, accountId, cols: 100, rows: 24 }).then(
      (r) => {
        started = r.result;
        if (live) setLogin(started);
        else void client.call("terminal.close", { terminalId: started.terminalId }).catch(() => {});
      },
      (err) => live && setError(callFailure(err)),
    );
    return () => {
      live = false;
      if (!started) return;
      // A login still running ends with the dialog; its screen goes with it.
      void client.call("terminal.close", { terminalId: started.terminalId }).catch(() => {});
      disposeHost(started.terminalId);
    };
  }, [accountId, providerId, client, attempt]);

  const name = providerName(provider);
  const signedIn = account?.status === "ready";
  return (
    <Dialog
      wide
      open={accountId !== null}
      onClose={onClose}
      title={account ? `Sign in to ${account.name}` : "Sign in"}
      description={`${name}'s own sign-in runs below, in this account's folder. Finish it on the page it opens; Mythra never sees your password.`}
      actions={
        signedIn ? (
          <Button variant="key" data-autofocus="" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            {ended && <Button onClick={() => setAttempt((n) => n + 1)}>Start again</Button>}
            <Button onClick={onClose}>Cancel</Button>
          </>
        )
      }
    >
      {login && <Screen login={login} />}
      <p className={styles.state}>
        {signedIn ? (
          <StatusLine ok>Signed in as {account?.email ?? account?.auth.label}</StatusLine>
        ) : ended ? (
          <StatusLine ok={false}>The sign-in ended without signing in.</StatusLine>
        ) : (
          <StatusLine ok={false} todo>
            Waiting for the sign-in to finish…
          </StatusLine>
        )}
      </p>
      <Problem>{error}</Problem>
    </Dialog>
  );
}
