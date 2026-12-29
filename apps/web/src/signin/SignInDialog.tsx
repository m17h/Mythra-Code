// The one sign-in dialog (U2; product.md, "Signing in"). The click that opened it started the
// provider's own login, so there's nothing to press here: finish it in the browser, and it says who
// is signed in. What the engine reports decides every word (`ProviderInfo.signIns`), so an account
// that was fine all along is never called done early. The login's terminal, or its link, is folded
// behind "Browser didn't open?", and opens by itself only when the login can't go on without the
// user or failed. Closing it while it waits cancels the login, which changes nothing.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useClient, useProviders } from "../data/hooks.ts";
import { useOpenLink } from "../data/openLink.ts";
import { useValue } from "../data/value.ts";
import { disposeHost, useTerminalHost } from "../drawer/terminalHost.ts";
import { Problem, StatusLine } from "../settings/parts.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyText } from "../ui/CopyText.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Icon, Spinner } from "../ui/Icon.tsx";
import styles from "./SignInDialog.module.css";
import {
  type Asked,
  asked,
  begin,
  cancel,
  isSignedOut,
  type Provider,
  type SignInRun,
  signedInAs,
  signInName,
} from "./signin.ts";

/** Lives beside the routes, so a sign-in outlasts the page or the timeline row it began on. */
export function SignInHost() {
  const current = useValue(asked);
  // What it showed last stays while it fades out.
  const [shown, setShown] = useState<Asked | null>(null);
  if (current && current !== shown) setShown(current);
  return shown ? <SignInDialog about={shown} open={current !== null} /> : null;
}

function SignInDialog({ about, open }: { about: Asked; open: boolean }) {
  const client = useClient();
  const { providers } = useProviders();
  const { runId, refused, accountId } = about;
  const provider = providers.get(about.provider);
  const reported = provider?.signIns?.find((r) => r.id === runId);
  // The engine drops a run as the dialog closes, and when another one replaces it.
  const last = useRef<SignInRun>(undefined);
  if (reported) last.current = reported;
  else if (last.current?.id !== runId) last.current = undefined;
  const run = reported ?? last.current;
  const gone = open && !reported && run !== undefined && run.state !== "done";

  useEffect(() => {
    if (!open && runId) disposeHost(runId);
  }, [open, runId]);

  const failed = refused !== undefined || gone || run?.state === "failed";
  const close = () => {
    asked.set(null);
    if (runId) cancel(client, runId);
  };
  if (!provider) return null;
  const name = providerName(provider);

  let actions: ReactNode;
  if (failed) {
    actions = (
      <>
        <Button onClick={close}>Close</Button>
        <Button
          variant="key"
          data-autofocus=""
          onClick={() => begin(client, about.provider, accountId)}
        >
          Try again
        </Button>
      </>
    );
  } else if (run?.state === "done") {
    actions = (
      <Button variant="key" data-autofocus="" onClick={close}>
        Done
      </Button>
    );
  } else {
    actions = (
      <Button data-autofocus="" onClick={close}>
        {run?.state === "checking" ? "Close" : "Cancel"}
      </Button>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={`Sign in to ${signInName(provider, accountId)}`}
      actions={actions}
    >
      <div className={styles.now} role="status">
        {failed ? (
          <>
            <StatusLine ok={false}>The sign-in didn't go through</StatusLine>
            <p className={styles.words}>{refused ?? run?.problem ?? "It was stopped."}</p>
            <p className={styles.words}>{afterFailure(provider, accountId, name)}</p>
          </>
        ) : run?.state === "done" ? (
          <>
            <StatusLine ok>Signed in{run.who ? ` as ${run.who}` : ""}</StatusLine>
            <p className={styles.words}>
              {provider.billingOptions?.selected === "apiKey"
                ? `Your API key still pays for ${name}.`
                : "Your next message uses it. An agent already at work finishes on the sign-in it started with."}
            </p>
          </>
        ) : (
          <>
            <Working>
              {run?.state === "checking"
                ? "Checking your sign-in…"
                : run?.state === "browser"
                  ? "Finish signing in in your browser"
                  : "Opening your browser…"}
            </Working>
            {run?.state !== "checking" && (
              <p className={styles.words}>{whileWaiting(provider, accountId, name)}</p>
            )}
          </>
        )}
      </div>
      {run && (run.outputId || run.url) && run.state !== "done" && (
        <Fallback key={run.id} run={run} failed={failed} />
      )}
    </Dialog>
  );
}

function Working({ children }: { children: ReactNode }) {
  return (
    <span className={styles.working}>
      <Spinner />
      {children}
    </span>
  );
}

function whileWaiting(p: Provider, accountId: string, name: string): string {
  const safe = `It's ${name}'s own page, so Mythra never sees your password.`;
  if (p.billingOptions?.selected === "apiKey") {
    return `${safe} Your API key keeps paying for ${name}, and Cancel changes nothing.`;
  }
  const who = signedInAs(p, accountId);
  return who
    ? `${safe} Until you finish, or if you cancel, you stay signed in as ${who}.`
    : `${safe} Cancel changes nothing.`;
}

/** What a failed sign-in left: the engine looked at the account again before saying it. */
function afterFailure(p: Provider, accountId: string, name: string): string {
  const who = signedInAs(p, accountId);
  if (who) return `You're still signed in as ${who}.`;
  return isSignedOut(p, accountId)
    ? `${name} is still signed out.`
    : "Nothing else changed: your sign-in is as it was.";
}

/** The other way to finish: the login's own terminal, or its link. */
function Fallback({ run, failed }: { run: SignInRun; failed: boolean }) {
  const needed = failed || run.needsUser === true;
  const [picked, setPicked] = useState<boolean>();
  const open = picked ?? needed;
  const id = useId();
  return (
    <div className={styles.fallback}>
      <button
        type="button"
        className={styles.opener}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setPicked(!open)}
      >
        <span className={styles.chevron}>
          <Icon name="chevron-down" size={12} />
        </span>
        {failed ? "What it said" : "Browser didn't open?"}
      </button>
      {open && (
        <div id={id} className={styles.more}>
          {run.outputId ? (
            <>
              {!failed && (
                <p className={styles.words}>
                  Copy the link below into a browser. If the page gives you a code, paste it here.
                </p>
              )}
              <Screen id={run.id} outputId={run.outputId} />
            </>
          ) : (
            run.url && <Link url={run.url} />
          )}
        </div>
      )}
    </div>
  );
}

function Link({ url }: { url: string }) {
  const link = useOpenLink();
  return (
    <>
      <p className={styles.words}>Open this link in a browser on this computer.</p>
      <code className={styles.url}>{url}</code>
      <div className={styles.linkActions}>
        <Button size="sm" disabled={!link.allowed} onClick={() => link.open(url)}>
          Open again
        </Button>
        <CopyText text={url} label="Copy link" />
      </div>
      <Problem>{link.notOpened}</Problem>
    </>
  );
}

function Screen({ id, outputId }: { id: string; outputId: string }) {
  const client = useClient();
  const box = useRef<HTMLDivElement>(null);
  const host = useTerminalHost(client, { id, outputId, cwd: "" });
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
