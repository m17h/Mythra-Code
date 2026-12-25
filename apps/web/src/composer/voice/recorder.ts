// One dictation clip, recorded in the webview with MediaRecorder (product.md §2.16). The audio stays
// in memory until it's sent to `voice.transcribe` or dropped; it is never stored. Cancel stops the
// microphone and throws the chunks away, so nothing recorded can be sent afterwards.

/** The containers `voice.transcribe` accepts (protocol.md §4.3). */
type VoiceMime = "audio/webm" | "audio/ogg" | "audio/wav" | "audio/mp4";

/** 6 MiB of decoded audio is the protocol's cap for one clip. */
export const MAX_BYTES = 6 * 1024 * 1024;
/** One recording stops at 5 minutes (product.md §2.16). */
const MAX_MS = 5 * 60_000;
/** Stop a little before the byte cap: the last chunk and the container's tail still have to fit. */
const SIZE_MARGIN = 256 * 1024;
/** Speech at 32 kbps Opus is about 1.2 MB in 5 minutes, far under the cap. */
const BITS_PER_SECOND = 32_000;
const CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];

export interface Clip {
  blob: Blob;
  mime: VoiceMime;
  durationMs: number;
}

/** What ended a recording that nobody stopped. */
export type Limit = "time" | "size" | "micLost";

export type MicProblem = "denied" | "noDevice" | "busy" | "unsupported";

/** Why the microphone couldn't be opened, from the DOMException `getUserMedia` threw. */
export class MicError extends Error {
  readonly problem: MicProblem;
  constructor(problem: MicProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

function micProblem(err: unknown): MicProblem {
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "noDevice";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "unsupported";
}

function pickMime(): string | undefined {
  const isSupported = globalThis.MediaRecorder?.isTypeSupported;
  if (!isSupported) return undefined;
  return CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
}

/** The base container of a recorder's mime type ("audio/webm;codecs=opus" → "audio/webm"). */
function baseMime(type: string): VoiceMime | undefined {
  const base = type.split(";")[0]?.trim().toLowerCase();
  return base === "audio/webm" ||
    base === "audio/ogg" ||
    base === "audio/wav" ||
    base === "audio/mp4"
    ? base
    : undefined;
}

export class Recorder {
  readonly #stream: MediaStream;
  readonly #rec: MediaRecorder;
  readonly #startedAt: number;
  readonly #levels: { ctx: AudioContext; analyser: AnalyserNode; buf: Uint8Array } | undefined;
  readonly #timer: ReturnType<typeof setTimeout>;
  #chunks: Blob[] = [];
  #bytes = 0;
  #done = false;

  private constructor(stream: MediaStream, rec: MediaRecorder, onLimit: (why: Limit) => void) {
    this.#stream = stream;
    this.#rec = rec;
    this.#startedAt = performance.now();
    this.#levels = levelsFor(stream);
    rec.ondataavailable = (event) => {
      if (this.#done || !event.data.size) return;
      this.#chunks.push(event.data);
      this.#bytes += event.data.size;
      if (this.#bytes >= MAX_BYTES - SIZE_MARGIN) onLimit("size");
    };
    // It stops by itself when its microphone goes away (unplugged, switched off).
    rec.onstop = () => {
      if (!this.#done) onLimit("micLost");
    };
    this.#timer = setTimeout(() => onLimit("time"), MAX_MS);
  }

  /** Opens the microphone and starts recording. Throws MicError when it can't. */
  static async start(onLimit: (why: Limit) => void): Promise<Recorder> {
    const media = globalThis.navigator?.mediaDevices;
    if (!media?.getUserMedia || !globalThis.MediaRecorder) {
      throw new MicError("unsupported", "this window can't record audio");
    }
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
    } catch (err) {
      throw new MicError(micProblem(err), (err as Error)?.message ?? String(err));
    }
    const mimeType = pickMime();
    let recorder: Recorder;
    try {
      const rec = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: BITS_PER_SECOND,
      });
      // The handlers are in place before it starts, so no chunk can arrive unheard.
      recorder = new Recorder(stream, rec, onLimit);
    } catch (err) {
      for (const track of stream.getTracks()) track.stop();
      throw new MicError("unsupported", (err as Error)?.message ?? String(err));
    }
    try {
      // Chunks every second, so the size cap is watched while recording, not found out at the end.
      recorder.#rec.start(1000);
    } catch (err) {
      recorder.cancel();
      throw new MicError("unsupported", (err as Error)?.message ?? String(err));
    }
    return recorder;
  }

  /** The input level now, 0 to 1 (RMS of the latest samples), or 0 without Web Audio. */
  level(): number {
    const l = this.#levels;
    if (!l) return 0;
    l.analyser.getByteTimeDomainData(l.buf as Uint8Array<ArrayBuffer>);
    let sum = 0;
    for (const v of l.buf) {
      const x = (v - 128) / 128;
      sum += x * x;
    }
    // Speech RMS rarely passes 0.3; stretch it so a normal voice fills most of the meter.
    return Math.min(1, Math.sqrt(sum / l.buf.length) * 3.2);
  }

  /** Stops recording and returns the clip. */
  stop(): Promise<Clip> {
    if (this.#done) return Promise.reject(new Error("the recording already ended"));
    const rec = this.#rec;
    return new Promise<Clip>((resolve, reject) => {
      rec.onstop = () => {
        const durationMs = Math.max(1, Math.round(performance.now() - this.#startedAt));
        const type = rec.mimeType || this.#chunks[0]?.type || "audio/webm";
        const mime = baseMime(type);
        const chunks = this.#chunks;
        this.#finish();
        if (!mime) reject(new Error(`unsupported recording format ${type}`));
        else resolve({ blob: new Blob(chunks, { type: mime }), mime, durationMs });
      };
      rec.onerror = () => {
        this.#finish();
        reject(new Error("the recording failed"));
      };
      if (rec.state === "inactive") rec.onstop?.(new Event("stop"));
      else rec.stop();
    });
  }

  /** Stops the microphone and drops everything recorded. */
  cancel(): void {
    if (this.#done) return;
    this.#rec.onstop = null;
    this.#rec.ondataavailable = null;
    if (this.#rec.state !== "inactive") this.#rec.stop();
    this.#finish();
  }

  #finish() {
    this.#done = true;
    this.#chunks = [];
    this.#bytes = 0;
    clearTimeout(this.#timer);
    for (const track of this.#stream.getTracks()) track.stop();
    void this.#levels?.ctx.close().catch(() => undefined);
  }
}

function levelsFor(stream: MediaStream) {
  if (typeof AudioContext === "undefined") return undefined;
  try {
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    // A context made after an await can start suspended (autoplay rules); it only reads levels.
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    return { ctx, analyser, buf: new Uint8Array(analyser.fftSize) };
  } catch {
    return undefined;
  }
}

/** A clip as base64, for `voice.transcribe`'s `audioBase64`. */
export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("couldn't read the recording"));
    reader.readAsDataURL(blob);
  });
}
