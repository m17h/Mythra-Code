// Dictation into a composer (product.md §2.16, keyboard.md › Global). The mic button and Ctrl+Space
// work the same way: hold to talk and let go to transcribe, or tap to start and tap again to finish.
// Esc cancels and discards the audio. The transcript goes in at the cursor and is never sent.
//
// The key never reaches this side: the engine reads it from the OS keychain. All the web knows is
// `voice.status`'s `configured` flag and provider, and nothing else from that answer is kept.
import { selectConnection, selectSettings } from "@mythra/client";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCanCall } from "../../data/commands.ts";
import { useClient, useSelector } from "../../data/hooks.ts";
import {
  callNotice,
  MIC_LOST,
  NO_KEY,
  NOTHING_HEARD,
  STOPPED_AT_LIMIT,
  TOO_LONG,
  type VoiceNotice,
} from "./messages.ts";
import { type Limit, MAX_BYTES, Recorder, toBase64 } from "./recorder.ts";
import { insertAt, type KeyCombo, matchesCombo, parseCombo, releasesCombo } from "./text.ts";

/** A press held at least this long is push-to-talk (let go to finish); shorter is a tap (toggle). */
const HOLD_MS = 350;
/** The engine gives the upstream 60 s (packages/voice); wait a little longer for its answer. */
const TRANSCRIBE_TIMEOUT_MS = 75_000;

type VoicePhase =
  /** The engine can't transcribe, or this device may not: `why` says which. */
  | "unavailable"
  /** No key in the keychain yet: the mic explains and links to Settings › Providers. */
  | "setup"
  | "idle"
  /** Waiting for the microphone (the first time, the permission prompt). */
  | "starting"
  | "recording"
  | "transcribing";

export interface VoiceStatus {
  configured: boolean;
  provider: "openai" | "openrouter" | undefined;
}

/** Only the two fields the UI needs; anything else in the answer is dropped on purpose. */
export function pickStatus(result: unknown): VoiceStatus {
  const r = (result ?? {}) as { configured?: unknown; provider?: unknown };
  const provider = r.provider === "openai" || r.provider === "openrouter" ? r.provider : undefined;
  return { configured: r.configured === true, provider };
}

interface Session {
  id: number;
  recorder?: Recorder;
  pressedAt: number;
  /** The press that started it has been let go (so a second press finishes). */
  released: boolean;
}

export interface VoiceModel {
  phase: VoicePhase;
  why: string | undefined;
  startedAt: number | undefined;
  combo: KeyCombo;
  notice: VoiceNotice | undefined;
  status: VoiceStatus | undefined;
  level: () => number;
  press: () => void;
  release: () => void;
  /** Esc or ×: stops recording and drops the audio, or drops a transcript that's still coming. */
  cancel: () => void;
  dismiss: () => void;
}

export function useVoice({
  field,
  text,
  setText,
  blocked,
  scope,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  /** The draft as shown. */
  text: string;
  setText: (text: string) => void;
  /** Why the composer can't take input right now (the thread is closed). */
  blocked?: string | undefined;
  /** What the draft belongs to (the thread). When it changes, a recording or transcript in flight is dropped. */
  scope?: string | undefined;
}): VoiceModel {
  const client = useClient();
  const { phase: connection, hello } = useSelector(selectConnection);
  const settings = useSelector(selectSettings);
  const canTranscribe = useCanCall("voice.transcribe");
  const supported = hello?.capabilities.includes("voice") === true;
  const spec = settings?.voice.pushToTalkKey;
  const combo = useMemo(() => parseCombo(spec), [spec]);

  const [status, setStatus] = useState<VoiceStatus>();
  const [phase, setPhase] = useState<"idle" | "starting" | "recording" | "transcribing">("idle");
  const [startedAt, setStartedAt] = useState<number>();
  const [notice, setNotice] = useState<VoiceNotice>();
  const session = useRef<Session | undefined>(undefined);
  const seq = useRef(0);
  const latest = useRef({ text, setText });
  latest.current = { text, setText };

  const ready = connection === "ready";
  const why = !ready
    ? "Waiting for the engine"
    : !supported
      ? "This engine build can't transcribe audio"
      : !canTranscribe
        ? "This device can't dictate"
        : blocked;

  // `voice.status` on connect, whenever settings change (the key is set from Settings), and when
  // the window comes back to the front.
  const refresh = useCallback(async () => {
    try {
      const result = await client.call("voice.status", {});
      const next = pickStatus(result);
      setStatus(next);
      return next;
    } catch {
      return undefined;
    }
  }, [client]);
  const rev = settings?.rev;
  useEffect(() => {
    if (!ready || !supported) return;
    void rev;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ready, supported, rev, refresh]);

  const end = useCallback(() => {
    session.current = undefined;
    setPhase("idle");
    setStartedAt(undefined);
  }, []);

  const insert = useCallback(
    (piece: string) => {
      const el = field.current;
      const { text: now, setText: set } = latest.current;
      const start = el ? el.selectionStart : now.length;
      const stop = el ? el.selectionEnd : now.length;
      const next = insertAt(now, start, stop, piece);
      set(next.text);
      requestAnimationFrame(() => {
        const target = field.current;
        if (!target || target.closest("[inert]")) return;
        target.focus({ preventScroll: true });
        target.setSelectionRange(next.caret, next.caret);
      });
    },
    [field],
  );

  const finish = useCallback(
    async (limit?: Limit) => {
      const s = session.current;
      const recorder = s?.recorder;
      if (!s || !recorder) return;
      setPhase("transcribing");
      setStartedAt(undefined);
      try {
        const clip = await recorder.stop();
        if (session.current?.id !== s.id) return;
        if (clip.blob.size > MAX_BYTES) {
          setNotice(TOO_LONG);
          return;
        }
        const audioBase64 = await toBase64(clip.blob);
        if (session.current?.id !== s.id) return;
        const { result } = await client.call(
          "voice.transcribe",
          { audioBase64, mime: clip.mime, durationMs: clip.durationMs },
          { timeoutMs: TRANSCRIBE_TIMEOUT_MS },
        );
        if (session.current?.id !== s.id) return;
        const said = String(result.text ?? "").trim();
        if (said) insert(said);
        if (limit === "time") setNotice(STOPPED_AT_LIMIT);
        else if (!said) setNotice(NOTHING_HEARD);
        else setNotice(limit === "micLost" ? MIC_LOST : undefined);
      } catch (err) {
        if (session.current?.id !== s.id) return;
        // The draft is never touched on failure; the audio is dropped (product.md §2.16).
        const n = callNotice(err);
        if (n === NO_KEY) setStatus((now) => ({ configured: false, provider: now?.provider }));
        setNotice(n);
      } finally {
        if (session.current?.id === s.id) end();
      }
    },
    [client, end, insert],
  );

  const start = useCallback(async () => {
    const id = ++seq.current;
    session.current = { id, pressedAt: performance.now(), released: false };
    setNotice(undefined);
    setPhase("starting");
    try {
      const recorder = await Recorder.start((limit) => {
        if (session.current?.id === id) void finish(limit);
      });
      if (session.current?.id !== id) {
        recorder.cancel();
        return;
      }
      session.current.recorder = recorder;
      setPhase("recording");
      setStartedAt(Date.now());
    } catch (err) {
      if (session.current?.id !== id) return;
      setNotice(callNotice(err));
      end();
    }
  }, [end, finish]);

  const available = !why;
  const configured = status?.configured;

  const press = useCallback(() => {
    const s = session.current;
    if (s) {
      // A second press finishes a tapped recording; presses while transcribing do nothing.
      if (s.recorder && s.released && phase === "recording") void finish();
      return;
    }
    if (!available) return;
    if (configured === false) {
      // The key may have been added since: ask again before explaining.
      void refresh().then((now) => {
        if (now?.configured) void start();
        else setNotice(NO_KEY);
      });
      return;
    }
    void start();
  }, [available, configured, phase, finish, refresh, start]);

  const release = useCallback(() => {
    const s = session.current;
    if (!s || s.released) return;
    s.released = true;
    // Held long enough and recording: push-to-talk, so letting go finishes. Let go while the
    // microphone was still opening (a permission prompt), it keeps recording until the next press.
    if (s.recorder && performance.now() - s.pressedAt >= HOLD_MS) void finish();
  }, [finish]);

  const cancel = useCallback(() => {
    const s = session.current;
    if (!s) return;
    s.recorder?.cancel();
    end();
  }, [end]);

  // Hold-to-talk and Esc, wherever focus is, for the composer on screen.
  const handlers = useRef({ press, release, cancel });
  handlers.current = { press, release, cancel };
  useEffect(() => {
    let holding = false;
    function onDown(event: KeyboardEvent) {
      if (event.key === "Escape" && session.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        handlers.current.cancel();
        return;
      }
      if (!matchesCombo(event, combo) || !onScreen(field.current)) return;
      event.preventDefault();
      if (event.repeat || holding) return;
      holding = true;
      handlers.current.press();
    }
    function onUp(event: KeyboardEvent) {
      if (!holding || !releasesCombo(event, combo)) return;
      holding = false;
      handlers.current.release();
    }
    function onBlur() {
      if (!holding) return;
      holding = false;
      handlers.current.release();
    }
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [combo, field]);

  // Leaving the thread (or the composer unmounting) never leaves the microphone on, and a
  // transcript still coming never lands in another thread's draft.
  useEffect(() => {
    void scope;
    return () => {
      session.current?.recorder?.cancel();
      session.current = undefined;
      setPhase("idle");
      setStartedAt(undefined);
      setNotice(undefined);
    };
  }, [scope]);

  const level = useCallback(() => session.current?.recorder?.level() ?? 0, []);

  const shown: VoicePhase =
    phase !== "idle" ? phase : why ? "unavailable" : configured === false ? "setup" : "idle";
  return {
    phase: shown,
    why,
    startedAt,
    combo,
    notice,
    status,
    level,
    press,
    release,
    cancel,
    dismiss: () => setNotice(undefined),
  };
}

/** The composer is on screen: not under Settings, a pushed agent view, or a modal dialog. */
function onScreen(el: HTMLElement | null) {
  if (!el?.isConnected || el.closest("[inert]")) return false;
  return !document.querySelector('[data-state="open"] > [aria-modal="true"]');
}
