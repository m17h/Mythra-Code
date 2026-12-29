// One provider in Settings › Providers: its logo, name and state on one line, the action that fixes
// it when it isn't ready, and who pays where it offers the choice. Everything else opens under it:
// its key (`apiKey`), its sign-ins (`accounts`), and its version and program. All of it comes from
// what the engine reports, never from which provider it is.
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { MAIN } from "../composer/accounts.ts";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { errorText } from "../drawer/data.ts";
import { openGuide } from "../frame/guide.ts";
import { useSignIn } from "../signin/signin.ts";
import { Button } from "../ui/Button.tsx";
import { Accounts, SignInAgain, signInState } from "./Accounts.tsx";
import { useBilling, WhoPays } from "./Billing.tsx";
import type { Settings } from "./data.ts";
import foldStyles from "./Fold.module.css";
import { Fold, Line } from "./Fold.tsx";
import { ProviderKey } from "./ProviderKey.tsx";
import { Problem, StatusLine } from "./parts.tsx";
import { providerState } from "./provider-state.ts";
import styles from "./Settings.module.css";
import { useRefresh } from "./useRefresh.ts";

type Provider = EntityOf<"provider">;

/** The sign-in of a provider that has just one. */
function OnlySignIn({ provider }: { provider: Provider }) {
  const { ok, todo, text } = signInState(provider, true);
  return (
    <Line label="Sign-in" end={<SignInAgain provider={provider} accountId={MAIN} ready={ok} />}>
      <StatusLine ok={ok} todo={todo}>
        {text}
      </StatusLine>
    </Line>
  );
}

export function ProviderRow({
  provider,
  settings,
}: {
  provider: Provider;
  settings: Settings | null;
}) {
  const [open, setOpen] = useState(false);
  // Opened by "Add key" or "Replace key": the key's field is ready to type in.
  const [keyFirst, setKeyFirst] = useState(false);
  const [guideProblem, setGuideProblem] = useState<string>();
  const refresh = useRefresh(provider.id);
  const signIn = useSignIn(provider);
  const billing = useBilling(provider, settings, () => {
    setKeyFirst(true);
    setOpen(true);
  });
  const state = providerState(provider);
  const { fix } = state;
  const name = providerName(provider);
  const isOpen = open || billing?.asking === true;

  function toggle(next: boolean) {
    setKeyFirst(false);
    if (!next) billing?.cancel();
    setOpen(next);
  }

  const check = (
    <Button size="sm" busy={refresh.busy} disabled={!refresh.allowed} onClick={refresh.run}>
      Check again
    </Button>
  );
  const action =
    fix === "check" ? (
      check
    ) : fix === "addKey" || fix === "replaceKey" ? (
      !isOpen && (
        <Button
          size="sm"
          onClick={() => {
            setKeyFirst(true);
            setOpen(true);
          }}
        >
          {fix === "addKey" ? "Add key" : "Replace key"}
        </Button>
      )
    ) : fix ? (
      <Button
        size="sm"
        variant="key"
        disabled={!signIn.allowed}
        onClick={() => signIn.signIn(fix.signIn)}
      >
        Sign in
      </Button>
    ) : null;
  const showKey =
    provider.apiKey && (!billing || billing.value === "apiKey" || provider.apiKey.saved);
  const problem = refresh.error ?? billing?.error;

  return (
    <Fold
      icon={<ProviderLogo provider={provider} size={16} />}
      title={name}
      state={
        <>
          <StatusLine ok={state.tone === "ok"} todo={state.tone === "todo"}>
            {state.word}
          </StatusLine>
          <span className={foldStyles.detail} data-tip-overflow="">
            {state.detail}
          </span>
        </>
      }
      end={
        (action || billing) && (
          <>
            {action}
            {billing && <WhoPays name={name} billing={billing} />}
          </>
        )
      }
      problem={problem}
      open={isOpen}
      onToggle={toggle}
    >
      {state.tone !== "ok" && fix === "check" && (
        <Line
          label={provider.error ? "What's wrong" : "What to do"}
          end={
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setGuideProblem(undefined);
                openGuide("providers").catch((err) => setGuideProblem(errorText(err)));
              }}
            >
              Setup guide
            </Button>
          }
        >
          {provider.error || `${state.detail}.`}
          <Problem>{guideProblem}</Problem>
        </Line>
      )}
      {showKey && (
        <ProviderKey
          key={keyFirst ? "first" : "key"}
          provider={provider}
          begin={keyFirst}
          idle={billing?.value === "subscription" ? "Not in use" : undefined}
          {...(billing?.asking ? { onSaved: billing.saved, onCancel: billing.cancel } : {})}
        />
      )}
      {provider.accounts ? (
        <Accounts provider={provider} />
      ) : (
        signIn.offered && <OnlySignIn provider={provider} />
      )}
      <Line label="Version" tone="fact" end={fix === "check" ? undefined : check}>
        {provider.version && `${provider.version} · `}
        <span className={styles.muted}>
          {provider.version ? "needs" : "Needs"} {provider.minVersion} or later
        </span>
      </Line>
      {provider.binaryPath && (
        <Line label="Program" tone="fact">
          <span className={styles.mono}>{provider.binaryPath}</span>
        </Line>
      )}
    </Fold>
  );
}
