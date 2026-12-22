// Settings' engine data: the `settings` and `relay` topics, the queries behind the pickers, and one
// write helper. The screen shows what the engine reports; a control shows the value it asked for only
// while that write is in flight, then follows the engine again (AGENTS.md › State).
import {
  CallError,
  type EntityOf,
  selectConnection,
  selectRelayStatus,
  selectSettings,
  selectTopic,
  topicKey,
} from "@mythra/client";
import type { ModelInfo, ProviderId, SettingsPatch } from "@mythra/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";

export type Settings = EntityOf<"settings">;
export type RelayStatus = EntityOf<"relayStatus">;

/** Words for a failed call. Never the raw arguments: a key or a draft must not reach the screen. */
export function callFailure(err: unknown): string {
  if (err instanceof CallError) {
    if (err.code === "REVISION_CONFLICT") return "Changed somewhere else in the meantime.";
    if (err.code === "FORBIDDEN") return "This window isn't allowed to change settings.";
    return err.message || err.code;
  }
  return "The engine didn't answer.";
}

/** The engine's settings, subscribed while a Settings section is on screen. */
export function useEngineSettings() {
  const client = useClient();
  useEffect(() => client.subscribe("settings").unsubscribe, [client]);
  const settings = useSelector(selectSettings);
  const topic = useSelector((s) => selectTopic(s, topicKey({ topic: "settings" })));
  return { settings, phase: topic?.phase };
}

export function useRelay() {
  const client = useClient();
  useEffect(() => client.subscribe("relay").unsubscribe, [client]);
  const status = useSelector(selectRelayStatus);
  const topic = useSelector((s) => selectTopic(s, topicKey({ topic: "relay" })));
  return { status, phase: topic?.phase };
}

/**
 * One settings write per gesture, with the settings revision the client holds (`settings.update` is
 * `expectRev: req`). Never retried: a refusal shows its reason and the control falls back to the
 * engine's value. `shown(engineValue)` gives what a control should show right now.
 */
export function useSettingsWrite<T>(settings: Settings | null) {
  const client = useClient();
  const allowed = useCanCall("settings.update");
  const [pending, setPending] = useState<{ value: T; fromRev: number; done: boolean }>();
  const [error, setError] = useState<string>();
  const rev = settings?.rev ?? 0;
  // Once the write is answered, the engine's next revision (or the value itself) takes over.
  const live = pending && !(pending.done && rev > pending.fromRev);

  const write = useCallback(
    async (value: T, patch: SettingsPatch) => {
      if (!allowed) return false;
      setError(undefined);
      setPending({ value, fromRev: rev, done: false });
      try {
        await client.call("settings.update", { patch });
        setPending((p) => (p && p.value === value ? { ...p, done: true } : p));
        return true;
      } catch (err) {
        setPending(undefined);
        setError(callFailure(err));
        return false;
      }
    },
    [client, allowed, rev],
  );

  return {
    write,
    error,
    disabled: !allowed || !settings,
    shown: (engineValue: T): T => (live ? pending.value : engineValue),
  };
}

export interface TitleProvider {
  provider: ProviderId;
  models: readonly ModelInfo[];
  suggested: string | null;
}

/** Who can write titles, and who does while the user hasn't chosen (null: nobody). */
export interface TitleModels {
  providers: readonly TitleProvider[];
  automatic: { provider: ProviderId; model: string } | null;
}

/**
 * `titles.models`: a query, so asking again is safe. Asked on every connection and each time the
 * engine reports a provider again, so "Automatic" follows what's ready.
 */
export function useTitleModels() {
  const client = useClient();
  const reported = useSelector((s) => s.entities.provider);
  const connection = useSelector(selectConnection);
  const ready = connection.phase === "ready";
  const [state, setState] = useState<{ list?: TitleModels; error?: string }>({});
  useEffect(() => {
    void reported;
    if (!ready) return;
    let live = true;
    client.call("titles.models", {}).then(
      (r) =>
        live &&
        setState({
          list: {
            providers: (r?.providers ?? []) as TitleProvider[],
            automatic: (r?.automatic ?? null) as TitleModels["automatic"],
          },
        }),
      (err) => live && setState({ error: callFailure(err) }),
    );
    return () => {
      live = false;
    };
  }, [client, ready, reported]);
  return state;
}

/**
 * `voice.status`: whether a dictation key is saved, and for which service. Never the key. Asked
 * again when a provider that runs on a key Mythra keeps (`apiKey`) reports another state, since
 * that key can be the dictation key (OpenRouter's is), changed from its own row. A provider with a
 * billing choice keeps a key of its own, so its key doesn't count.
 */
export function useVoiceStatus() {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const ready = connection.phase === "ready";
  const keys = useSelector((st) =>
    [...st.entities.provider.values()]
      .flatMap((p) => (p.apiKey && !p.billingOptions ? [`${p.id}:${p.apiKey.saved}`] : []))
      .join(","),
  );
  const [status, setStatus] = useState<{ configured: boolean; provider?: string }>();
  const [error, setError] = useState<string>();
  const ask = useRef(0);
  const reload = useCallback(() => {
    const n = ++ask.current;
    client.call("voice.status", {}).then(
      (r) => {
        if (n !== ask.current) return;
        setError(undefined);
        setStatus({
          configured: r?.configured === true,
          ...(r?.provider ? { provider: r.provider } : {}),
        });
      },
      (err) => n === ask.current && setError(callFailure(err)),
    );
  }, [client]);
  useEffect(() => {
    void keys;
    if (ready) reload();
  }, [ready, reload, keys]);
  return { status, error, reload };
}
