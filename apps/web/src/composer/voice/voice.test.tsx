// @vitest-environment happy-dom
// Dictation's real risks: the voice key showing up anywhere on the web side, Esc leaving audio that
// still gets sent, and a failed transcription eating the draft.
import type { MythraClient } from "@mythra/client";
import {
  FakeEngine,
  FakeRpcError,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../../data/connect.ts";
import { EngineContext } from "../../data/hooks.ts";
import { until } from "../../testing/until.ts";
import { Composer } from "../Composer.tsx";
import { pickStatus } from "./useVoice.ts";

const SECRET = "sk-proj-THIS-MUST-NEVER-REACH-THE-WEB";
const provider = {
  id: "claude",
  status: "ready",
  minVersion: "1.0.0",
  auth: { billing: "subscription", label: "Claude Max", fingerprint: "fp0" },
  isolated: false,
  capabilities: {
    steer: true,
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    images: false,
    permissionModes: [{ id: "default", label: "Default", level: "ask" }],
    efforts: null,
    mythraTools: true,
    nativeSubagents: true,
    skills: "native",
  },
};
const A = makeThread({ id: "thr_A" });

/** A microphone and MediaRecorder that hand over one small chunk per second asked for. */
class FakeRecorder {
  static last: FakeRecorder | undefined;
  static isTypeSupported = (type: string) => type === "audio/webm;codecs=opus";
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: ((event: Event) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["voice-chunk-1"], { type: this.mimeType }) });
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["voice-chunk-2"], { type: this.mimeType }) });
    queueMicrotask(() => this.onstop?.(new Event("stop")));
  }
}

let engine: FakeEngine;
let client: MythraClient | undefined;
let root: Root;
let host: HTMLDivElement;
/** The engine can't be reached until this resolves. */
let away: Promise<void> | undefined;
let track: { stop: ReturnType<typeof vi.fn> };
const drafts = new Map<string, string>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  away = undefined;
  track = { stop: vi.fn() };
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("provider", provider);
  engine.put("thread", A);
  drafts.clear();
  engine.handle("draft.set", (args) => {
    const id = String(args.threadId);
    drafts.set(id, String(args.text));
    const draftRev = drafts.size;
    engine.put("draft", {
      threadId: id,
      text: String(args.text),
      attachments: [],
      draftRev,
      updatedAt: TEST_TIME,
      updatedBy: "me",
    });
    return { draftRev };
  });
  engine.handle("providers.models", () => ({
    models: [{ id: "claude-opus-5-5", provider: "claude", label: "Opus 5.5", default: true }],
  }));
  // An engine that (wrongly) put the key in its answer: the web must still keep only the flag.
  engine.handle("voice.status", () => ({ configured: true, provider: "openai", key: SECRET }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client?.close();
  client = undefined;
  host.remove();
  FakeRecorder.last = undefined;
  vi.unstubAllGlobals();
});

async function mount() {
  const c = connectWeb(
    async () => {
      await away;
      return { ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" };
    },
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  client = c;
  await act(async () => {
    root.render(
      <EngineContext value={c}>
        <Composer threadId={A.id} />
      </EngineContext>,
    );
  });
  await act(() => waitFor(c, (s) => s.topics.get(`thread:${A.id}`)?.phase === "live"));
  await until(() => calls("voice.status").length > 0);
  return c;
}

const calls = (method: string) => engine.requests.filter((r) => r.method === method);
const field = () => host.querySelector("textarea") as HTMLTextAreaElement;
const mic = () =>
  host.querySelector(
    'button[aria-label="Dictate"], button[aria-label="Finish dictation"]',
  ) as HTMLButtonElement;

function type(text: string) {
  const el = field();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** A quick Ctrl+Space: starts dictation, or finishes one that was started with a tap. */
async function tapHotkey() {
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "Space", key: " ", ctrlKey: true, cancelable: true }),
    );
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space", key: " ", ctrlKey: true }));
  });
}

async function startRecording() {
  await tapHotkey();
  await until(() => mic().getAttribute("aria-label") === "Finish dictation");
  expect(host.textContent).toContain("0:0");
}

it("never holds the voice key: only the configured flag is kept, and nothing sent carries it", async () => {
  engine.handle("voice.transcribe", () => ({ text: "hello there" }));
  const c = await mount();
  await startRecording();
  await tapHotkey();
  await until(() => field().value === "hello there");

  expect(pickStatus({ configured: true, provider: "openai", key: SECRET })).toEqual({
    configured: true,
    provider: "openai",
  });
  const sent = JSON.stringify(engine.requests);
  expect(sent).not.toContain(SECRET);
  expect(calls("voice.setKey")).toHaveLength(0);
  expect(host.innerHTML).not.toContain(SECRET);
  const state = JSON.stringify(c.store.getSnapshot(), (_k, v) =>
    v instanceof Map ? [...v.entries()] : v,
  );
  expect(state).not.toContain(SECRET);
});

it("Esc while recording stops the microphone and discards the audio: nothing is transcribed", async () => {
  engine.handle("voice.transcribe", () => ({ text: "should never be asked" }));
  await mount();
  await act(async () => type("draft before"));
  await startRecording();
  const recorder = FakeRecorder.last;

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  });
  await until(() => mic().getAttribute("aria-label") === "Dictate");
  expect(track.stop).toHaveBeenCalled();
  // A late chunk or stop event from the recorder can't bring the audio back.
  recorder?.ondataavailable?.({ data: new Blob(["late"]) });
  recorder?.onstop?.(new Event("stop"));
  await act(async () => new Promise((r) => setTimeout(r, 30)));
  expect(calls("voice.transcribe")).toHaveLength(0);
  expect(field().value).toBe("draft before");
});

it("a failed transcription keeps the draft as it was and says why", async () => {
  engine.handle("voice.transcribe", () => {
    throw new FakeRpcError("UPSTREAM_FAILED", "openai 503: service unavailable");
  });
  await mount();
  await act(async () => type("keep this draft"));
  await startRecording();
  await tapHotkey();
  await until(() => calls("voice.transcribe").length === 1);
  await until(() => host.textContent?.includes("Couldn't transcribe") === true);

  expect(host.textContent).toContain("openai 503: service unavailable");
  expect(field().value).toBe("keep this draft");
  expect(drafts.get(A.id)).toBe("keep this draft");
  expect(mic().getAttribute("aria-label")).toBe("Dictate");
  const args = calls("voice.transcribe")[0]?.params.args as { mime: string; audioBase64: string };
  expect(args.mime).toBe("audio/webm");
  expect(atob(args.audioBase64)).toBe("voice-chunk-1voice-chunk-2");
});

it("ends the recording when its microphone goes away, and keeps what was said", async () => {
  engine.handle("voice.transcribe", () => ({ text: "hello there" }));
  await mount();
  await startRecording();
  // Unplugged: the browser ends the recorder by itself.
  await act(async () => FakeRecorder.last?.stop());
  await until(() => field().value === "hello there");
  expect(mic().getAttribute("aria-label")).toBe("Dictate");
  expect(host.textContent).toContain("The microphone was disconnected.");
});

it("stops listening at the second press while the engine is away, and transcribes once it's back", async () => {
  engine.handle("voice.transcribe", () => ({ text: "hello there" }));
  const c = await mount();
  await startRecording();
  let back = () => {};
  away = new Promise((resolve) => {
    back = resolve;
  });
  await act(async () => engine.dropConnections());
  await act(() => waitFor(c, (s) => s.connection.phase !== "ready"));
  await tapHotkey();
  await until(() => track.stop.mock.calls.length > 0);
  expect(calls("voice.transcribe")).toHaveLength(0);
  back();
  await until(() => field().value === "hello there");
});
