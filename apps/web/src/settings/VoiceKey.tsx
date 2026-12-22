// The dictation key (M3.10): an OpenAI or OpenRouter key the engine keeps in the OS keychain
// (`voice.setKey`, `voice.clearKey`). The screen never shows a saved key: `voice.status` reports only
// whether one is saved and for which service. A key being typed lives only in an uncontrolled
// password field (never in React state, so never mirrored into a `value` attribute); the field is
// emptied the moment the engine accepts it, and the key is never logged.
import { useEffect, useRef, useState } from "react";
import { Icon } from "../composer/icons.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { callFailure, useVoiceStatus } from "./data.ts";
import foldStyles from "./Fold.module.css";
import { Fold, Line } from "./Fold.tsx";
import { Problem, StatusLine } from "./parts.tsx";
import v from "./VoiceKey.module.css";

type Service = "openai" | "openrouter";
const SERVICES: { value: Service; label: string }[] = [
  { value: "openai", label: "OpenAI" },
  { value: "openrouter", label: "OpenRouter" },
];
const serviceName = (s: string | undefined) =>
  SERVICES.find((x) => x.value === s)?.label ?? "a speech service";

/** A refusal's words, with the key itself taken out should the engine ever echo it. */
export function scrubKey(message: string, key: string): string {
  return key ? message.split(key).join("•••") : message;
}

export function VoiceKey() {
  const client = useClient();
  const canSet = useCanCall("voice.setKey");
  const canClear = useCanCall("voice.clearKey");
  const { status, error: statusError, reload } = useVoiceStatus();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [service, setService] = useState<Service>("openai");
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const saved = status?.configured === true;
  const form = editing || (status !== undefined && !saved);

  async function save() {
    const key = field.current?.value.trim() ?? "";
    if (!key || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call("voice.setKey", { provider: service, key });
      if (field.current) field.current.value = "";
      setTyped(false);
      setEditing(false);
      reload();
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
      await client.call("voice.clearKey", {});
      setConfirmRemove(false);
      reload();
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
  }

  const known = status !== undefined;
  // Opened by "Add key", the key's field is ready to type in.
  const adding = useRef(false);
  useEffect(() => {
    if (open && adding.current) field.current?.focus();
    adding.current = false;
  }, [open]);

  return (
    <Fold
      icon={<Icon name="mic" size={16} />}
      title="Dictation key"
      state={
        <>
          {known && (
            <StatusLine ok={saved} todo={!saved}>
              {saved ? `Saved · ${serviceName(status.provider)}` : "Not set"}
            </StatusLine>
          )}
          <span className={foldStyles.detail} data-tip-overflow="">
            Turns what you say into text
          </span>
        </>
      }
      end={
        known &&
        !saved &&
        !open && (
          <Button
            size="sm"
            onClick={() => {
              adding.current = true;
              setOpen(true);
            }}
          >
            Add key
          </Button>
        )
      }
      problem={statusError}
      open={open}
      onToggle={(next) => {
        if (!next) cancel();
        setConfirmRemove(false);
        setOpen(next);
      }}
    >
      {/* Not known yet (or the engine couldn't say): no controls that would guess. */}
      {!known ? (
        <Line label="Key">Not known yet</Line>
      ) : form ? (
        <div className={v.form}>
          <div>
            <div className={v.title}>{saved ? "Replace the key" : "Add a key"}</div>
            <div className={v.desc}>
              From OpenAI or OpenRouter. Kept in your computer's keychain, never shown again.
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
            <Segmented
              label="Speech service"
              options={SERVICES}
              value={service}
              onChange={setService}
            />
            <input
              className={v.input}
              type="password"
              name="dictation-key"
              autoComplete="off"
              spellCheck={false}
              aria-label={`${serviceName(service)} API key`}
              placeholder={`${serviceName(service)} API key`}
              ref={field}
              onChange={(e) => setTyped(e.currentTarget.value.trim() !== "")}
            />
            <Button type="submit" variant="key" busy={busy} disabled={!canSet || !typed}>
              Save key
            </Button>
            {saved && (
              <Button variant="ghost" onClick={cancel}>
                Cancel
              </Button>
            )}
          </form>
        </div>
      ) : (
        <Line
          label={`${serviceName(status.provider)} API key`}
          end={
            confirmRemove ? (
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
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canSet}
                  onClick={() => {
                    setService(status.provider === "openrouter" ? "openrouter" : "openai");
                    setEditing(true);
                  }}
                >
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
            )
          }
        >
          {confirmRemove
            ? "Remove the key? Dictation stops until you add one again."
            : "In your computer's keychain"}
          <Problem>{error}</Problem>
        </Line>
      )}
    </Fold>
  );
}
