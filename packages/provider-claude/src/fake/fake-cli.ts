// A stand-in for the `claude` binary that speaks its stream-json protocol to the real Agent SDK,
// playing a recorded fixture or a synthetic scenario. `MYTHRA_CLAUDE_FAKE` is `file:<path>` or
// `scenario:<name>`. Out frames are written as recorded (gaps capped); at each recorded in frame
// it waits for the matching input. Recorded UUIDs and the session id become the live ones.
// Inputs the script didn't record are handled the way the CLI does: an extra user message is a
// steer folded into the next result, an extra interrupt ends the run as cancelled. A key in
// ANTHROPIC_API_KEY makes it report the account Claude Code reports then (api-key-billing.json),
// and the key's scrub starts it in the default mode until it's asked for another (CLAUDE-077).
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { FAKE_VERSION, REC_SESSION, say } from "./frames.ts";
import { modeAskFrames } from "./mode-asks.ts";
import { describeContent, echoKeyFrames, refusalFrames, syntheticFrames } from "./scenarios.ts";

// `claude --version`, which detection runs before its probe.
if (process.argv.includes("--version")) {
  process.stdout.write(`${FAKE_VERSION} (Claude Code)\n`);
  process.exit(0);
}

type Data = Record<string, unknown>;
interface Frame {
  t: number;
  dir: "in" | "out" | "err";
  data: unknown;
}
type Kind = "user" | "permission" | "interrupt";

/** Recorded gaps are replayed up to this long. */
const MAX_GAP_MS = 50;
/** A shorter gap only lets input in between two frames: timers on Windows round it up to 16 ms. */
const MIN_GAP_MS = 20;
const spec = process.env.MYTHRA_CLAUDE_FAKE ?? "";
const frames: Frame[] = spec.startsWith("file:")
  ? readFileSync(spec.slice(5), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Frame)
      .filter((f) => "dir" in f)
  : syntheticFrames(spec.replace(/^scenario:/, ""));

const arg = (name: string): string | null => {
  const a = process.argv.find((x) => x.startsWith(`${name}=`));
  if (a) return a.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
};
const resumed = arg("--resume");
const liveSession = resumed ?? arg("--session-id") ?? REC_SESSION;
/**
 * The permission mode in effect. The key's scrub starts Claude Code in the default mode whatever
 * was asked; `set_permission_mode` changes it and the answer names it (permissions-on-key.json).
 * `MYTHRA_CLAUDE_FAKE_KEEP_MODE` plays a CLI that won't leave it.
 * quirk: CLAUDE-077
 */
let mode = process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
  ? "default"
  : (arg("--permission-mode") ?? "default");
const recordedSession = findSession() ?? REC_SESSION;
const ids = new Map<string, string>([[recordedSession, liveSession]]);

function findSession(): string | null {
  for (const f of frames) {
    const s = (f.data as Data | null)?.session_id;
    if (f.dir === "out" && typeof s === "string") return s;
  }
  return null;
}

const kindOf = (f: Frame): Kind | null => {
  const d = (f.data ?? {}) as Data;
  if (d.type === "user") return "user";
  if (d.type === "control_response") return "permission";
  if (d.type === "control_request" && (d.request as Data)?.subtype === "interrupt")
    return "interrupt";
  return null;
};

function emit(data: unknown): void {
  let text = JSON.stringify(data);
  for (const [rec, live] of ids) text = text.split(rec).join(live);
  process.stdout.write(`${text}\n`);
}

// ── Input ──────────────────────────────────────────────────────────────────────────────────────
const inbox: { kind: Kind; data: Data }[] = [];
let wake: (() => void) | null = null;
let aborted = false;
let prompt: { rec: string; live: string; started: boolean } | null = null;
const steers: string[] = [];
let pos = 0;
let waiting: Kind | null = null;
/** The last user message read off stdin, exactly as the SDK wrote it. */
let lastUser: Data | null = null;

const notify = () => {
  const w = wake;
  wake = null;
  w?.();
};

/** Whether the script records an interrupt before its next prompt. */
function interruptExpected(): boolean {
  if (waiting === "interrupt") return true;
  for (let i = pos; i < frames.length; i++) {
    const k = kindOf(frames[i] as Frame);
    if (k === "interrupt") return true;
    if (k === "user") return false;
  }
  return false;
}

function onInput(d: Data): void {
  if (d.type === "control_request") {
    const req = (d.request ?? {}) as Data;
    if (req.subtype === "initialize") {
      const init = frames.find(
        (f) => (f.data as Data)?.type === "control_response" && f.dir === "out",
      );
      const response = ((init?.data as Data)?.response ?? {}) as Data;
      emit({
        type: "control_response",
        response: keyed({ ...response, request_id: d.request_id }),
      });
      return;
    }
    if (req.subtype === "set_permission_mode" && !process.env.MYTHRA_CLAUDE_FAKE_KEEP_MODE) {
      mode = String(req.mode);
    }
    const answer = req.subtype === "set_permission_mode" ? { mode } : {};
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: d.request_id, response: answer },
    });
    if (req.subtype !== "interrupt") return;
    if (interruptExpected()) inbox.push({ kind: "interrupt", data: d });
    else aborted = true;
    notify();
    return;
  }
  if (d.type === "user") {
    // Claude queues a message sent while it works and says so at once.
    // quirk: CLAUDE-011
    if (prompt)
      emit({
        type: "command_lifecycle",
        command_uuid: d.uuid,
        state: "queued",
        session_id: liveSession,
      });
    inbox.push({ kind: "user", data: d });
  } else if (d.type === "control_response") inbox.push({ kind: "permission", data: d });
  notify();
}

async function take(kind: Kind): Promise<Data | null> {
  waiting = kind;
  try {
    for (;;) {
      if (aborted) return null;
      const i = inbox.findIndex((m) => m.kind === kind);
      if (i >= 0) return (inbox.splice(i, 1)[0] as { data: Data }).data;
      await new Promise<void>((r) => {
        wake = r;
      });
    }
  } finally {
    waiting = null;
  }
}

/** With a key in the environment, the account in the initialize answer is the key's.
 * quirk: CLAUDE-076 */
function keyed(response: Data): Data {
  if (!process.env.ANTHROPIC_API_KEY) return response;
  const fx = JSON.parse(readFileSync(KEY_FIXTURE, "utf8")) as Data;
  const account = ((fx.probe as Data).apiKey as Data).account;
  return { ...response, response: { ...(response.response as Data), account } };
}
const KEY_FIXTURE = new URL("../../fixtures/claude/api-key-billing.json", import.meta.url);

// ── Script ─────────────────────────────────────────────────────────────────────────────────────
const pause = (gap: number) =>
  new Promise<void>((r) => {
    if (gap < MIN_GAP_MS) setImmediate(r);
    else setTimeout(r, Math.min(MAX_GAP_MS, gap));
  });

/** Ends the running prompt the way Claude does after an interrupt, then skips to the next prompt. */
function cancelRun(): void {
  if (prompt?.started) {
    emit({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      terminal_reason: "aborted_streaming",
      user_message_uuids: [prompt.live, ...steers],
      session_id: liveSession,
    });
  }
  for (const u of [...steers, prompt?.live]) {
    if (u)
      emit({
        type: "command_lifecycle",
        command_uuid: u,
        state: "cancelled",
        session_id: liveSession,
      });
  }
  steers.length = 0;
  prompt = null;
  aborted = false;
  while (pos < frames.length && kindOf(frames[pos] as Frame) !== "user") pos++;
}

/** Extra user messages the script didn't expect become steers read before the result. */
function foldSteers(): void {
  for (let i = inbox.length - 1; i >= 0; i--) {
    const m = inbox[i] as { kind: Kind; data: Data };
    if (m.kind !== "user") continue;
    inbox.splice(i, 1);
    const u = String(m.data.uuid);
    steers.push(u);
    emit({ type: "command_lifecycle", command_uuid: u, state: "started", session_id: liveSession });
  }
}

async function run(): Promise<void> {
  if (resumed) {
    const restart = frames.findIndex((f) => (f.data as Data)?.op === "restart");
    pos = restart + 1;
  }
  let lastT: number | null = null;
  while (pos < frames.length) {
    if (aborted) {
      cancelRun();
      continue;
    }
    const f = frames[pos++] as Frame;
    const d = (f.data ?? {}) as Data;
    if (f.dir === "err") {
      process.stderr.write(String(f.data));
      continue;
    }
    if (f.dir === "in") {
      const kind = kindOf(f);
      if (!kind) continue;
      const got = await take(kind);
      if (!got) {
        pos--;
        continue;
      }
      if (kind === "user") {
        lastUser = got;
        ids.set(String(d.uuid), String(got.uuid));
        prompt ??= { rec: String(d.uuid), live: String(got.uuid), started: false };
      }
      continue;
    }
    if (d.type === "control_response") continue;
    if (d.type === "mythra_fake") {
      if (d.op === "exit") process.exit(Number(d.code ?? 1));
      if (d.op === "restart") break;
      if (d.op === "echoKey") {
        frames.splice(pos, 0, ...echoKeyFrames(String(d.id), process.env, mode));
      }
      if (d.op === "modelRefused") {
        frames.splice(pos, 0, ...refusalFrames(String(d.id), process.env, arg("--model") ?? ""));
      }
      if (d.op === "modeAsks") frames.splice(pos, 0, ...modeAskFrames(mode, process.cwd()));
      // Answers with what the prompt carried, so a test sees the bytes that crossed stdin, and
      // whether it was marked composed (which turns off `@` file mentions, CLAUDE-075).
      if (d.op === "describePrompt") {
        const text = describeContent((lastUser?.message as Data | undefined)?.content);
        const composed = lastUser?.client_composed === true ? " | client_composed" : "";
        for (const f of say(String(d.msg ?? "msg_describe"), text + composed)) emit(f.data);
      }
      continue;
    }
    if (lastT !== null) await pause(f.t - lastT);
    lastT = f.t;
    if (aborted) {
      pos--;
      continue;
    }
    if (d.type === "result") foldSteers();
    if (d.type === "result" && steers.length) {
      const named = Array.isArray(d.user_message_uuids) ? d.user_message_uuids : [];
      emit({ ...d, user_message_uuids: [...named, ...steers] });
      for (const u of steers.splice(0)) {
        emit({
          type: "command_lifecycle",
          command_uuid: u,
          state: "completed",
          session_id: liveSession,
        });
      }
      continue;
    }
    emit(d.type === "system" && d.subtype === "init" ? { ...d, permissionMode: mode } : d);
    if (d.type === "command_lifecycle" && prompt) {
      const live = ids.get(String(d.command_uuid)) ?? String(d.command_uuid);
      if (live === prompt.live && d.state === "started") prompt.started = true;
      if (live === prompt.live && (d.state === "completed" || d.state === "cancelled"))
        prompt = null;
    }
  }
  // Like the CLI, stay up until stdin closes.
}

// `MYTHRA_CLAUDE_FAKE_LOG`: one line per process with its argv, then every stdin line, so a test can
// see everything the SDK handed this "CLI" (the exactly-once fixture).
const wireLog = process.env.MYTHRA_CLAUDE_FAKE_LOG;
if (wireLog) appendFileSync(wireLog, `argv ${JSON.stringify(process.argv.slice(2))}\n`);
// The variables a key travels in, so a test sees it reach the process there and nowhere else.
const keyEnv = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"].map((k) => [
  k,
  process.env[k] ?? null,
]);
if (wireLog) appendFileSync(wireLog, `env ${JSON.stringify(Object.fromEntries(keyEnv))}\n`);

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  if (wireLog) appendFileSync(wireLog, `in ${line}\n`);
  try {
    onInput(JSON.parse(line) as Data);
  } catch {
    // Not JSON: the real CLI ignores it too.
  }
});
rl.on("close", () => process.exit(0));
void run();
