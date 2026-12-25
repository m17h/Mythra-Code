// What dictation says when it can't do something, in plain words (product.md §2.16: on an error the
// message shows and the audio is discarded). The engine's messages are already scrubbed of the key.
import { CallError } from "@mythra/client";
import { MicError } from "./recorder.ts";

export interface VoiceNotice {
  /** `noKey` gets a way to Settings › Providers. */
  kind: "noKey" | "error" | "info";
  text: string;
}

const MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const PRIVACY = MAC
  ? "System Settings › Privacy & Security › Microphone"
  : "Windows Settings › Privacy & security › Microphone";

export const NO_KEY: VoiceNotice = {
  kind: "noKey",
  text: "Dictation uses your own OpenAI or OpenRouter key.",
};

function micNotice(err: MicError): VoiceNotice {
  switch (err.problem) {
    case "denied":
      return {
        kind: "error",
        text: `Mythra can't use the microphone. Allow it in ${PRIVACY}, then try again.`,
      };
    case "noDevice":
      return { kind: "error", text: "No microphone found. Connect one and try again." };
    case "busy":
      return {
        kind: "error",
        text: "The microphone is in use by another app or isn't responding.",
      };
    default:
      return { kind: "error", text: "This window can't record audio." };
  }
}

export const TOO_LONG: VoiceNotice = {
  kind: "error",
  text: "That recording is too long to transcribe (over 6 MB). Try a shorter one.",
};

export const STOPPED_AT_LIMIT: VoiceNotice = {
  kind: "info",
  text: "Recording stops at 5 minutes. What you said so far was transcribed.",
};

export const MIC_LOST: VoiceNotice = {
  kind: "info",
  text: "The microphone was disconnected. What you said so far was transcribed.",
};

export const NOTHING_HEARD: VoiceNotice = {
  kind: "info",
  text: "No speech was recognized, so nothing was added.",
};

/** A failed `voice.transcribe` or `voice.status`. */
export function callNotice(err: unknown): VoiceNotice {
  if (err instanceof MicError) return micNotice(err);
  if (!(err instanceof CallError)) {
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "error", text: `Couldn't record: ${message}` };
  }
  switch (err.code) {
    case "VOICE_KEY_MISSING":
      return NO_KEY;
    case "TOO_LARGE":
      return TOO_LONG;
    case "TIMEOUT":
      return {
        kind: "error",
        text: "Transcription took too long, so the recording was discarded. Try again.",
      };
    case "DISCONNECTED":
    case "CLIENT_CLOSED":
      return {
        kind: "error",
        text: "Lost the connection to the engine, so the recording was discarded.",
      };
    case "CAPABILITY_UNSUPPORTED":
      return { kind: "error", text: "This engine build can't transcribe audio." };
    case "FORBIDDEN":
      return { kind: "error", text: "This device isn't allowed to dictate." };
    case "UPSTREAM_FAILED":
      return {
        kind: "error",
        text: `Couldn't transcribe: ${err.message.replace(/\.+$/, "")}.${err.retryable ? " Try again." : ""}`,
      };
    default:
      return { kind: "error", text: `Couldn't transcribe: ${err.message || err.code}` };
  }
}
