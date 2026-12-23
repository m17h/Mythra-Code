// The composer's dictation controls: the recording strip (red dot, elapsed time, level meter,
// cancel) and the mic button, plus the note under the box when dictation has something to say.
import { useRouter } from "@tanstack/react-router";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useSettingsNav } from "../../routes/nav.ts";
import { Icon } from "../../ui/Icon.tsx";
import styles from "../Composer.module.css";
import { Note, Tip } from "../parts.tsx";
import { clock, comboLabel } from "./text.ts";
import type { VoiceModel } from "./useVoice.ts";
import v from "./Voice.module.css";

export function VoiceControl({ voice }: { voice: VoiceModel }) {
  const { phase } = voice;
  const keys = comboLabel(voice.combo);
  return (
    <>
      {(phase === "starting" || phase === "recording" || phase === "transcribing") && (
        <div className={v.strip} data-phase={phase} role="status">
          {phase === "transcribing" ? (
            <>
              <span className={styles.spin}>
                <Icon name="arc" size={14} />
              </span>
              <span className={v.label}>Transcribing…</span>
            </>
          ) : phase === "starting" ? (
            <span className={v.label}>Opening the microphone…</span>
          ) : (
            <>
              <span className={v.dot} aria-hidden="true" />
              <span className={styles.visuallyHidden}>Recording</span>
              <Elapsed since={voice.startedAt} />
              <Meter read={voice.level} />
            </>
          )}
          <Tip label={phase === "transcribing" ? "Discard the transcript" : "Cancel"} keys="Esc">
            <button
              type="button"
              className={`${styles.ib} ${styles.sm}`}
              aria-label={phase === "transcribing" ? "Discard the transcript" : "Cancel dictation"}
              onClick={voice.cancel}
            >
              <Icon name="x" size={14} />
            </button>
          </Tip>
        </div>
      )}
      <MicButton voice={voice} keys={keys} />
    </>
  );
}

function MicButton({ voice, keys }: { voice: VoiceModel; keys: string }) {
  const { phase } = voice;
  const recording = phase === "recording" || phase === "starting";
  const disabled = phase === "unavailable" || phase === "transcribing";
  const tip =
    phase === "unavailable"
      ? (voice.why ?? "Dictation isn't available")
      : phase === "setup"
        ? "Set up dictation"
        : phase === "transcribing"
          ? "Transcribing…"
          : recording
            ? "Finish and transcribe"
            : "Hold to talk, or click to start";
  return (
    <Tip label={tip} keys={disabled || recording ? undefined : keys} align="end">
      <button
        type="button"
        className={`${styles.ib} ${v.mic}`}
        data-on={recording || undefined}
        aria-label={recording ? "Finish dictation" : "Dictate"}
        aria-pressed={recording}
        aria-disabled={disabled || undefined}
        aria-busy={phase === "transcribing" || undefined}
        // Mouse and touch: hold to talk, or a click toggles. Keyboard activation (detail 0) toggles.
        // The field keeps focus and its caret, which is where the transcript goes.
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0 || disabled) return;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // No capture (an unusual pointer): pointerup may land elsewhere, and a tap still toggles.
          }
          voice.press();
        }}
        onPointerUp={() => !disabled && voice.release()}
        onPointerCancel={() => !disabled && voice.release()}
        onClick={(event) => {
          if (event.detail !== 0 || disabled) return;
          voice.press();
          voice.release();
        }}
      >
        <Icon name="mic" />
      </button>
    </Tip>
  );
}

/** The elapsed time, ticking on its own so the composer doesn't re-render. */
function Elapsed({ since }: { since: number | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return <span className={v.time}>{clock(since ? Math.max(0, now - since) : 0)}</span>;
}

const BARS = [0.55, 0.85, 1, 0.75, 0.5];

/**
 * Five bars scaled from one CSS variable, written straight to the element about 20 times a second:
 * transforms only, no React renders.
 */
function Meter({ read }: { read: () => number }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    let last = 0;
    let shown = 0;
    const tick = (t: number) => {
      frame = requestAnimationFrame(tick);
      if (t - last < 50) return;
      last = t;
      const level = read();
      // Rise fast, fall slower, so the meter reads as a voice rather than flicker.
      shown = level > shown ? level : shown * 0.7 + level * 0.3;
      el.current?.style.setProperty("--level", shown.toFixed(3));
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [read]);
  return (
    <span ref={el} className={v.meter} aria-hidden="true">
      {BARS.map((k, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of bars
        <span key={i} style={{ "--k": k } as CSSProperties} />
      ))}
    </span>
  );
}

/** Dictation's note under the box. With no key, it links to Settings › Providers. */
export function VoiceNote({ voice }: { voice: VoiceModel }) {
  const n = voice.notice;
  if (!n) return null;
  return (
    <Note tone={n.kind === "error" ? "error" : undefined} dismiss={voice.dismiss}>
      {n.text}
      {n.kind === "noKey" && <SettingsLink />}
    </Note>
  );
}

function SettingsLink() {
  // The composer also renders outside the router in tests: then it only says where to go.
  const router = useRouter({ warn: false });
  return router ? <OpenProviders /> : <> Add one in Settings › Providers.</>;
}

function OpenProviders() {
  const nav = useSettingsNav();
  return (
    <>
      {" "}
      <button type="button" className={v.link} onClick={() => nav.open("providers")}>
        Add one in Settings › Providers
      </button>
    </>
  );
}
