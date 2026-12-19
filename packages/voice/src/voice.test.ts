// Voice against a local mock HTTP server; the real APIs are never called. Guards the request shapes
// of both providers, the error mapping, the deadline and cancellation, and that the key never leaks
// into status or error messages.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { VoiceError } from "./errors.ts";
import { memoryBackend } from "./key-store.ts";
import { createVoice, type Voice } from "./voice.ts";

const KEY = "sk-test-SECRET-0123456789abcdef";

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}
type Handler = (req: Seen, res: ServerResponse) => void;

let server: Server;
let base: string;
let handler: Handler;
let seen: Seen[];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const s = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      seen.push(s);
      handler(s, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  seen = [];
  handler = (_req, res) => json(res, 200, { text: " hello world " });
});

function json(res: ServerResponse, status: number, body: unknown, headers = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function voiceWith(provider: "openai" | "openrouter" | null, timeoutMs = 2_000) {
  const v = createVoice({
    backend: memoryBackend(),
    endpoints: { openai: `${base}/v1`, openrouter: `${base}/api/v1` },
    timeoutMs,
  });
  if (provider) await v.setKey(provider, `  ${KEY}  `);
  return v;
}

const audio = new Uint8Array([1, 2, 3, 4, 5]);

async function failure(p: Promise<unknown>): Promise<VoiceError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(VoiceError);
  const ve = err as VoiceError;
  expect(ve.message).not.toContain(KEY);
  return ve;
}

describe("key handling", () => {
  it("reports status without the key and clears it", async () => {
    const v = await voiceWith("openrouter");
    const status = await v.status();
    expect(status).toEqual({ configured: true, provider: "openrouter" });
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect(Object.keys(v)).not.toContain("getKey");
    await v.clearKey();
    expect(await v.status()).toEqual({ configured: false });
  });

  it("refuses an empty or whitespace key before storing it", async () => {
    const v = await voiceWith(null);
    expect((await failure(v.setKey("openai", "   "))).kind).toBe("badRequest");
    expect((await failure(v.setKey("openai", "sk-a b"))).kind).toBe("badRequest");
    expect(await v.status()).toEqual({ configured: false });
  });

  it("fails with noKey and sends nothing when no key is stored", async () => {
    const v = await voiceWith(null);
    const err = await failure(v.transcribe({ audio, mime: "audio/webm" }));
    expect(err.kind).toBe("noKey");
    expect(err.protocolCode).toBe("VOICE_KEY_MISSING");
    expect(seen).toHaveLength(0);
  });

  it("tests the stored key and a candidate on each provider's probe route", async () => {
    handler = (_req, res) => json(res, 200, { data: [] });
    const v = await voiceWith("openai");
    await v.testConnection();
    await v.testConnection({ candidate: { provider: "openrouter", key: "sk-or-other-key" } });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /v1/models", "GET /api/v1/key"]);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[1]?.headers.authorization).toBe("Bearer sk-or-other-key");
  });
});

describe("transcription requests", () => {
  it("posts multipart to OpenAI with model, language and a named file", async () => {
    const v = await voiceWith("openai");
    const out = await v.transcribe({ audio, mime: "audio/webm;codecs=opus", language: "en" });
    expect(out).toEqual({ text: "hello world" });
    const req = seen[0] as Seen;
    expect(`${req.method} ${req.url}`).toBe("POST /v1/audio/transcriptions");
    expect(req.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    const body = req.body.toString("latin1");
    expect(body).toContain('name="file"; filename="audio.webm"');
    expect(body).toContain("Content-Type: audio/webm");
    expect(body).toMatch(/name="model"\r\n\r\ngpt-4o-mini-transcribe\r\n/);
    expect(body).toMatch(/name="language"\r\n\r\nen\r\n/);
    expect(req.body.includes(Buffer.from(audio))).toBe(true);
  });

  it("posts base64 JSON to OpenRouter, with mp4 sent as m4a and a chosen model", async () => {
    const v = await voiceWith("openrouter");
    await v.transcribe({ audio, mime: "audio/mp4", model: "openai/whisper-1" });
    const req = seen[0] as Seen;
    expect(`${req.method} ${req.url}`).toBe("POST /api/v1/audio/transcriptions");
    expect(JSON.parse(req.body.toString("utf8"))).toEqual({
      model: "openai/whisper-1",
      input_audio: { data: Buffer.from(audio).toString("base64"), format: "m4a" },
    });
  });

  it("refuses unsupported, empty and oversized audio without a request", async () => {
    const v = await voiceWith("openai");
    expect((await failure(v.transcribe({ audio, mime: "video/mp4" }))).kind).toBe("badRequest");
    const empty = new Uint8Array(0);
    expect((await failure(v.transcribe({ audio: empty, mime: "audio/wav" }))).kind).toBe(
      "badRequest",
    );
    const big = new Uint8Array(6 * 1024 * 1024 + 1);
    expect((await failure(v.transcribe({ audio: big, mime: "audio/wav" }))).kind).toBe(
      "badRequest",
    );
    expect(seen).toHaveLength(0);
  });
});

describe("transcription errors", () => {
  it("maps 401 to auth and scrubs a key the provider echoes back", async () => {
    handler = (_req, res) =>
      json(res, 401, { error: { message: `Incorrect API key provided: ${KEY}. sk-abc***wxyz` } });
    const err = await failure((await voiceWith("openai")).transcribe({ audio, mime: "audio/wav" }));
    expect(err.kind).toBe("auth");
    expect(err.message).not.toMatch(/sk-abc/);
    expect(err.retryable).toBe(false);
  });

  it("maps 429 to rateLimit with Retry-After, and insufficient_quota to quota", async () => {
    handler = (_req, res) =>
      json(res, 429, { error: { message: "slow down" } }, { "retry-after": "7" });
    const v = await voiceWith("openai");
    const limited = await failure(v.transcribe({ audio, mime: "audio/wav" }));
    expect([limited.kind, limited.retryAfterMs, limited.retryable]).toEqual([
      "rateLimit",
      7000,
      true,
    ]);

    handler = (_req, res) =>
      json(res, 429, { error: { message: "You exceeded your quota", code: "insufficient_quota" } });
    const quota = await failure(v.transcribe({ audio, mime: "audio/wav" }));
    expect([quota.kind, quota.retryable]).toEqual(["quota", false]);
  });

  it("maps 5xx and a non-JSON reply to upstream", async () => {
    handler = (_req, res) => json(res, 503, { error: "overloaded" });
    const v = await voiceWith("openrouter");
    const err = await failure(v.transcribe({ audio, mime: "audio/ogg" }));
    expect([err.kind, err.status, err.protocolCode]).toEqual(["upstream", 503, "UPSTREAM_FAILED"]);

    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>");
    };
    expect((await failure(v.transcribe({ audio, mime: "audio/ogg" }))).kind).toBe("upstream");
  });

  it("times out a request the provider never answers", async () => {
    handler = () => {}; // never responds
    const v = await voiceWith("openai", 100);
    const err = await failure(v.transcribe({ audio, mime: "audio/wav" }));
    expect([err.kind, err.retryable]).toEqual(["timeout", true]);
  });

  it("reports cancellation when the caller aborts mid-request", async () => {
    handler = () => {};
    const v: Voice = await voiceWith("openai");
    const ctl = new AbortController();
    const pending = v.transcribe({ audio, mime: "audio/wav", signal: ctl.signal });
    setTimeout(() => ctl.abort(), 30);
    expect((await failure(pending)).kind).toBe("cancelled");
  });

  it("maps a refused connection to network", async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const v = createVoice({
      backend: memoryBackend(),
      endpoints: { openai: `http://127.0.0.1:${port}/v1` },
    });
    await v.setKey("openai", KEY);
    expect((await failure(v.transcribe({ audio, mime: "audio/wav" }))).kind).toBe("network");
  });
});
