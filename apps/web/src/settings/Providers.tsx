// Settings › Providers (round 3.2 p-settings-providers): every provider the engine reports
// (`providers` topic) with its logo, sign-in state and how it's paid for; a provider that offers a
// billing choice (`billingOptions`, Claude and Codex) gets it under its row, with its key; one that
// runs on a key Mythra keeps (`apiKey`, OpenRouter) gets its key controls. One that can run more than
// one sign-in (`accounts`, M3.38) lists them under it. Under them, the spending limits, while a
// provider is billed to a key (M3.36); then the dictation key.
import type { EntityOf } from "@mythra/client";
import { Fragment, useState } from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient, useProviders } from "../data/hooks.ts";
import { byText } from "../locale.ts";
import { Button } from "../ui/Button.tsx";
import { Accounts } from "./Accounts.tsx";
import { Billing } from "./Billing.tsx";
import { callFailure, useEngineSettings } from "./data.ts";
import { ProviderKey } from "./ProviderKey.tsx";
import { Group, Problem, Row, SectionHead, StatusLine } from "./parts.tsx";
import styles from "./Settings.module.css";
import { SpendingLimits } from "./SpendingLimits.tsx";
import { VoiceKey } from "./VoiceKey.tsx";

type Provider = EntityOf<"provider">;

/** What the engine says about a provider, in words: never a guess from a timer. */
export function providerState(p: Provider): { ok: boolean; todo?: boolean; text: string } {
  const version = p.version ? ` · ${p.version}` : "";
  // The provider refused the key it bills: the user has to replace it.
  if (p.status !== "ready" && p.apiKey?.rejected) {
    return { ok: false, text: `Key rejected. Replace your ${p.apiKey.label} below.` };
  }
  switch (p.status) {
    case "ready":
      if (p.billingOptions?.selected === "apiKey") {
        return {
          ok: true,
          text: `Ready · Billed to your ${p.apiKey?.label ?? "API key"}${version}`,
        };
      }
      // A provider on a key Mythra keeps isn't signed in to anything: it has its key.
      return p.apiKey && !p.billingOptions
        ? { ok: true, text: `Ready · ${p.auth.label || p.apiKey.label}${version}` }
        : { ok: true, text: `Signed in · ${p.auth.label || "unknown account"}${version}` };
    // Not a fault: a step that's the user's to take.
    case "needsSetup":
      return {
        ok: false,
        todo: true,
        text: p.apiKey ? `Needs your ${p.apiKey.label}. Add it below.` : "Needs setting up.",
      };
    case "notInstalled":
      return { ok: false, text: "Not installed. Install it, then check again." };
    case "tooOld":
      return {
        ok: false,
        text: `Version ${p.version ?? "?"} is too old. Needs ${p.minVersion} or later.`,
      };
    case "signedOut":
      return { ok: false, text: "Signed out. Sign in with its own app, then check again." };
    case "billingAmbiguous":
      return { ok: false, text: "Can't tell which account it would bill. Check its sign-in." };
    default:
      return { ok: false, text: p.error || "Unavailable." };
  }
}

function ProviderRow({ provider }: { provider: Provider }) {
  const client = useClient();
  const allowed = useCanCall("providers.refresh");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const state = providerState(provider);
  async function refresh() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call(
        "providers.refresh",
        provider.id === "unknown" ? {} : { provider: provider.id },
      );
    } catch (err) {
      setError(callFailure(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Row
      icon={<ProviderLogo provider={provider} size={16} />}
      title={providerName(provider)}
      desc={
        <>
          <StatusLine ok={state.ok} todo={state.todo}>
            {state.text}
          </StatusLine>
          <Problem>{error}</Problem>
        </>
      }
    >
      <Button busy={busy} disabled={!allowed} onClick={() => void refresh()}>
        Check again
      </Button>
    </Row>
  );
}

export function Providers() {
  const { status, providers } = useProviders();
  const { settings } = useEngineSettings();
  const list = [...providers.values()].sort((a, b) => byText(String(a.id), String(b.id)));
  return (
    <>
      <SectionHead title="Providers" sub="The agents Mythra runs, and how each one is paid for." />
      <Group>
        {list.map((p) => (
          <Fragment key={p.id}>
            <ProviderRow provider={p} />
            {p.billingOptions ? (
              <Billing provider={p} settings={settings} />
            ) : (
              p.apiKey && <ProviderKey provider={p} />
            )}
            <Accounts provider={p} />
          </Fragment>
        ))}
        {!list.length && (
          <Row
            title={
              status?.phase === "error" ? "Couldn't load the providers" : "Looking for providers…"
            }
            desc={
              <span className={styles.muted}>
                Claude Code, Codex and OpenRouter show here once the engine reports them.
              </span>
            }
          />
        )}
      </Group>
      <SpendingLimits providers={list} rev={settings?.rev} />
      <Group title="Dictation">
        <VoiceKey />
      </Group>
    </>
  );
}
