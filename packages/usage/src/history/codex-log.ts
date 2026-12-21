// Codex's rollouts: `<CODEX_HOME>/sessions/**/rollout-*.jsonl` and `archived_sessions/`, some
// archived ones zstd-compressed (`.jsonl.zst`). Since 0.1xx each model response writes a
// `token_usage_record` keyed by its response id; older rollouts only have cumulative `token_count`
// events, which count until a file's first record. Counts follow OpenAI's convention: cache reads
// (and writes) are inside `input_tokens`, reasoning inside `output_tokens`. A sub-agent's rollout
// names the session at the top that started it, and one on Mythra's key route was billed to the key
// (M3.37).
//
// quirk: CODEX-065
//
// Worker-loadable: Node built-ins and relative imports only.
import { count, type FactSink, keyId, text, type UsageEvent } from "./events.ts";

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;

/** A line is read only when it contains one of these (see CLAUDE_MARKERS on why they're exact). */
export const CODEX_MARKERS: readonly string[] = [
  '"type":"session_meta"',
  '"type":"turn_context"',
  '"type":"token_usage_record"',
  '"type":"token_count"',
];

/** What a rollout has said so far that later lines need. JSON, so a scan can stop and resume. */
export interface CodexState {
  /** The file's own `session_meta` was read; a fork's file goes on with its parent's. */
  meta: boolean;
  /** The thread id (Mythra's session id for a Codex thread). */
  session: string | null;
  /** `codex`, `openrouter`, or null for a local model, which the history leaves out. */
  provider: string | null;
  folder: string | null;
  model: string | null;
  /** The thread is a fork (or a sub-agent forked from its parent), which replays its parent. */
  fork: boolean;
  /** A fork's creation time: replayed events logged with their first time come before it. */
  forkedAt: number | null;
  /** A `token_usage_record` was read, so `token_count` no longer counts. */
  records: boolean;
  /** The last counted `token_count` total: [input, cached, cache write, output, reasoning]. */
  prev: number[] | null;
}

export function newCodexState(): CodexState {
  return {
    meta: false,
    session: null,
    provider: "codex",
    folder: null,
    model: null,
    fork: false,
    forkedAt: null,
    records: false,
    prev: null,
  };
}

// quirk: OPENROUTER-010
/** Which provider served a model provider id, or null for local models (decisions/0012). */
export function codexProvider(id: string | null): string | null {
  const p = (id ?? "").toLowerCase();
  if (p.includes("openrouter")) return "openrouter";
  if (/\b(lmstudio|lm-studio|ollama|oss)\b/.test(p)) return null;
  return "codex";
}

/** Mythra's own model provider for an OpenAI key (CODEX-062): its rollouts were billed to the key. */
// quirk: CODEX-062
const KEY_ROUTE = "mythra-openai";

/** The model of a request logged before any line named one; it shows as a model with no price. */
export const UNKNOWN_MODEL = "unknown";

const KINDS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
] as const;
const counts = (u: Rec): number[] => KINDS.map((k) => count(u[k]));

function event(st: CodexState, key: string, at: number, model: string, c: number[]): UsageEvent {
  const [input = 0, cached = 0, written = 0, output = 0, reasoning = 0] = c;
  return {
    id: keyId(key),
    at,
    provider: st.provider ?? "codex",
    model,
    folder: st.folder,
    session: st.session,
    input: Math.max(0, input - cached - written),
    output,
    cacheRead: Math.min(cached, input),
    cacheWrite: written,
    cacheWriteLong: 0,
    reasoning: Math.min(reasoning, output),
  };
}

/** Reads one parsed line into the state, returning the request it records, if any. */
export function codexEvent(json: unknown, st: CodexState, facts?: FactSink): UsageEvent | null {
  const line = obj(json);
  const payload = obj(line?.payload);
  if (!line || !payload) return null;
  const at = Date.parse(String(line.timestamp));
  if (line.type === "session_meta") {
    if (st.meta) return null;
    st.meta = true;
    st.session = text(payload.id) ?? text(payload.session_id);
    st.folder = text(payload.cwd);
    st.provider = codexProvider(text(payload.model_provider));
    const born = Date.parse(String(payload.timestamp));
    st.fork = text(payload.forked_from_id) !== null;
    st.forkedAt = st.fork && Number.isFinite(born) ? born : null;
    const own = st.session;
    if (own) {
      // A sub-agent's own id is its thread's; `session_id` is the session at the top.
      // quirk: CODEX-066
      const top = text(payload.session_id);
      const root = top && top !== own ? top : text(payload.parent_thread_id);
      if (root && root !== own) facts?.(own, { root });
      if (text(payload.model_provider) === KEY_ROUTE) facts?.(own, { billing: "apiKey" });
    }
    return null;
  }
  if (line.type === "turn_context") {
    st.model = text(payload.model) ?? st.model;
    st.folder = text(payload.cwd) ?? st.folder;
    return null;
  }
  if (line.type === "token_usage_record") {
    const usage = obj(payload.usage);
    if (!usage) return null;
    st.records = true;
    const model = text(payload.model) ?? st.model ?? UNKNOWN_MODEL;
    if (st.provider === null || !Number.isFinite(at)) return null;
    const c = counts(usage);
    const response = text(payload.response_id);
    const key = response
      ? `codex:response:${response}`
      : `codex:record:${text(payload.thread_id) ?? st.session}:${at}:${c.join(",")}`;
    const thread = text(payload.thread_id);
    const top = text(payload.session_id);
    // quirk: CODEX-066
    if (thread && top && top !== thread) facts?.(thread, { root: top });
    return event(thread ? { ...st, session: thread } : st, key, at, model, c);
  }
  if (line.type === "event_msg" && payload.type === "token_count" && !st.records) {
    return tokenCount(obj(payload.info), at, st);
  }
  return null;
}

/** An older rollout's cumulative `token_count`: the request is `last_token_usage`. */
function tokenCount(info: Rec | null, at: number, st: CodexState): UsageEvent | null {
  const totalUsage = obj(info?.total_token_usage);
  if (!info || !totalUsage) return null;
  const total = counts(totalUsage);
  const prev = st.prev;
  if (prev && total.every((n, i) => n === prev[i])) return null; // the same total, logged again
  st.prev = total;
  // A fork replays its parent's events before its first own turn, some logged at the fork's time
  // (0.148-0.149): the parent's file counts those.
  if (st.fork && (st.model === null || (st.forkedAt !== null && at < st.forkedAt))) return null;
  const lastUsage = obj(info.last_token_usage);
  const grew = prev !== null && total.every((n, i) => n >= (prev[i] ?? 0));
  const use = lastUsage
    ? counts(lastUsage)
    : grew
      ? total.map((n, i) => n - (prev?.[i] ?? 0))
      : total;
  if (st.provider === null || !Number.isFinite(at) || use.every((n) => n === 0)) return null;
  const key = `codex:count:${st.session}:${total.join(",")}:${use.join(",")}`;
  return event(st, key, at, st.model ?? UNKNOWN_MODEL, use);
}
