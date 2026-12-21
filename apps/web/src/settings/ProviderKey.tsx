// A provider's own API key (M3.25), for any provider whose info carries `apiKey` (OpenRouter's is
// the dictation key: the engine says so in `apiKey.note`; Claude's and Codex's bill when the user
// chooses so, M3.32). Added, replaced or removed with `providers.setKey` and `providers.clearKey`.
// As with the dictation key, the screen never shows a saved key, only whether one is saved and
// whether the provider refused it; a key being typed lives only in an uncontrolled password field,
// is emptied once the engine takes it, and is never logged.
import type { EntityOf } from "@mythra/client";
import { useEffect, useRef, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { callFailure } from "./data.ts";
import { Problem, Row, StatusLine } from "./parts.tsx";
// The same form as the dictation key's.
import v from "./VoiceKey.module.css";
import { scrubKey } from "./VoiceKey.tsx";

type Provider = EntityOf<"provider">;

export function ProviderKey({
  provider,
  idle,
  onSaved,
  onCancel,
}: {
  provider: Provider;
  /** Said beside a saved key nothing bills right now. */
  idle?: string | undefined;
  /** After the engine took a key. */
  onSaved?: () => void;
  /** Offers Cancel on the first key's form too. */
  onCancel?: () => void;
}) {
  const client = useClient();
  const canSet = useCanCall("providers.setKey");
  const canClear = useCanCall("providers.clearKey");
  const canOpen = useCanCall("host.openUrl");
  const field = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  // A first key saved, and the engine checking it: until the provider reports it saved.
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const info = provider.apiKey;
  const saved = info?.saved === true;
  const { status } = provider;

  // The engine re-detects the provider after a key change; its new state ends the wait.
  // biome-ignore lint/correctness/useExhaustiveDependencies: saved and status are the triggers
  useEffect(() => setChecking(false), [saved, status]);

  if (!info || provider.id === "unknown") return null;
  const id = provider.id;
  const name = providerName(provider);

  async function save() {
    const key = field.current?.value.trim() ?? "";
    if (!key || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call("providers.setKey", { provider: id, key });
      if (field.current) field.current.value = "";
      setTyped(false);
      setEditing(false);
      if (!saved) setChecking(true);
      onSaved?.();
    } catch (err) {
      setError(`Not saved: ${scrubKey(callFailure(err), key)}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call("providers.clearKey", { provider: id });
      setConfirmRemove(false);
    } catch (err) {
      setError(`Not removed: ${callFailure(err)}`);
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    if (field.current) field.current.value = "";
    setTyped(false);
    setEditing(false);
    setError(undefined);
    onCancel?.();
  }

  const getKey = info.getKeyUrl;
  // Also when the new state arrived before the call's answer.
  if (checking && !saved) {
    return (
      <Row title={info.label} desc={<span>Saved. Checking it with {name}…</span>}>
        <StatusLine ok>Saved</StatusLine>
      </Row>
    );
  }

  if (saved && !editing) {
    const refused = info.rejected === true;
    return (
      <Row
        title={info.label}
        desc={
          <>
            {confirmRemove
              ? `Remove the key?${idle ? "" : ` ${name} stops until you add one again.`} `
              : ""}
            {refused && !confirmRemove
              ? `${name} didn't accept this key. Replace it to go on. `
              : ""}
            {idle}
            {info.note}
            <Problem>{error}</Problem>
          </>
        }
      >
        {confirmRemove ? (
          <>
            <Button
              size="sm"
              negative
              busy={busy}
              disabled={!canClear}
              onClick={() => void remove()}
            >
              Remove key
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <>
            {refused ? (
              <StatusLine ok={false}>Rejected</StatusLine>
            ) : (
              <StatusLine ok>Saved</StatusLine>
            )}
            <Button size="sm" variant="ghost" disabled={!canSet} onClick={() => setEditing(true)}>
              Replace
            </Button>
            <Button
              size="sm"
              variant="ghost"
              negative
              disabled={!canClear}
              onClick={() => setConfirmRemove(true)}
            >
              Remove
            </Button>
          </>
        )}
      </Row>
    );
  }

  return (
    <div className={v.form}>
      <div>
        <div className={v.title}>{saved ? `Replace the ${info.label}` : info.label}</div>
        <div className={v.desc}>
          {name} is billed to this key{onSaved ? " once you save it" : ""}. It stays in your
          computer's keychain and is never shown again. {info.note}
          <Problem>{error}</Problem>
        </div>
      </div>
      <form
        className={v.fields}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className={v.input}
          type="password"
          name={`${id}-key`}
          autoComplete="off"
          spellCheck={false}
          aria-label={info.label}
          placeholder={info.label}
          ref={field}
          onChange={(e) => setTyped(e.currentTarget.value.trim() !== "")}
        />
        <Button type="submit" variant="key" busy={busy} disabled={!canSet || !typed}>
          Save key
        </Button>
        {getKey && canOpen && (
          <Button variant="ghost" onClick={() => void client.call("host.openUrl", { url: getKey })}>
            Get a key
          </Button>
        )}
        {(saved || onCancel) && (
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        )}
      </form>
    </div>
  );
}
