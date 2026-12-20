// Settings › Providers (round 3.2 p-settings-providers): Claude Code and Codex with their logos,
// sign-in state and how each is paid for, as the engine reports them (`providers` topic), plus the
// dictation key. Provider API keys and spending limits aren't engine settings yet (see PROGRESS.md).
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient, useProviders } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { callFailure } from "./data.ts";
import { Group, Problem, Row, SectionHead, StatusLine } from "./parts.tsx";
import styles from "./Settings.module.css";
import { VoiceKey } from "./VoiceKey.tsx";

type Provider = EntityOf<"provider">;

/** What the engine says about a provider, in words: never a guess from a timer. */
export function providerState(p: Provider): { ok: boolean; text: string } {
  const version = p.version ? ` · ${p.version}` : "";
  switch (p.status) {
    case "ready":
      return { ok: true, text: `Signed in · ${p.auth.label || "unknown account"}${version}` };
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
          <StatusLine ok={state.ok}>{state.text}</StatusLine>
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
  const list = [...providers.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return (
    <>
      <SectionHead title="Providers" sub="The agents Mythra runs, and how each one is paid for." />
      <Group>
        {list.map((p) => (
          <ProviderRow key={p.id} provider={p} />
        ))}
        {!list.length && (
          <Row
            title={
              status?.phase === "error" ? "Couldn't load the providers" : "Looking for providers…"
            }
            desc={
              <span className={styles.muted}>
                Claude Code and Codex show here once the engine reports them.
              </span>
            }
          />
        )}
      </Group>
      <Group title="Dictation">
        <VoiceKey />
      </Group>
    </>
  );
}
