// Recording raw provider frames for replay fixtures. Opt-in with MYTHRA_RECORD=1; every frame is
// scrubbed of secrets before it touches the disk. Fixture format (JSONL):
//   {"fixture":1,"provider":"codex","scenario":"approval","recordedAt":"…"}   ← header
//   {"t":12,"dir":"in","data":{…}}                                            ← one frame per line
// `dir` is from the adapter's side: `in` = written to the provider, `out` = read from it, `err` =
// stderr text. `data` is the parsed JSON frame, or the raw line when it wasn't JSON.
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

export const FrameDir = z.enum(["in", "out", "err"]);
export const RawFrame = z.object({ t: z.number().min(0), dir: FrameDir, data: z.unknown() });
export type RawFrame = z.infer<typeof RawFrame>;

export const FixtureHeader = z.looseObject({
  fixture: z.literal(1),
  provider: z.string(),
  scenario: z.string().optional(),
  recordedAt: z.string(),
  versions: z.record(z.string(), z.string()).optional(),
});
export type FixtureHeader = z.infer<typeof FixtureHeader>;

export interface FrameRecorder {
  readonly path: string;
  record(dir: RawFrame["dir"], data: unknown): void;
  close(): Promise<void>;
}

export interface ScrubOptions {
  /** Replaced by `~` wherever it appears (both slash styles, any case). */
  homeDir?: string;
  /** Exact values to remove, such as the session's MCP bearer token. */
  secrets?: readonly string[];
}

const SCRUBBED = "[scrubbed]";
const SECRET_KEY =
  /^(?:x-api-key|authorization|cookie|set-cookie|password|passwd|.*secret.*|.*api[-_]?key|.*credentials?|(?:access|refresh|id|auth|bearer|session|oauth)?[-_]?token)$/i;
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Returns a deep copy with secret-looking keys, tokens, emails and the home folder replaced. */
export function scrubSecrets(value: unknown, options: ScrubOptions = {}): unknown {
  const homes = homeVariants(options.homeDir);
  const secrets = (options.secrets ?? []).filter((s) => s.length >= 4);
  const scrubString = (s: string): string => {
    let out = s;
    for (const secret of secrets) out = out.split(secret).join(SCRUBBED);
    for (const re of SECRET_PATTERNS) out = out.replace(re, SCRUBBED);
    out = out.replace(EMAIL, "user@example.com");
    for (const h of homes) out = out.replace(h, "~");
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return scrubString(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, inner] of Object.entries(v)) {
        out[k] =
          SECRET_KEY.test(k) && typeof inner === "string" && inner !== "" ? SCRUBBED : walk(inner);
      }
      return out;
    }
    return v;
  };
  return walk(value);
}

function homeVariants(home: string | undefined): RegExp[] {
  if (!home || home.length < 3) return [];
  const forms = new Set([
    home,
    home.replaceAll("\\", "/"),
    home.replaceAll("/", "\\"),
    home.replaceAll("\\", "\\\\"),
  ]);
  return [...forms].map((f) => new RegExp(f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"));
}

export interface RecorderOptions {
  path: string;
  provider: string;
  scenario?: string;
  versions?: Record<string, string>;
  scrub?: ScrubOptions;
}

export function createFileRecorder(options: RecorderOptions): FrameRecorder {
  mkdirSync(dirname(options.path), { recursive: true });
  const out = createWriteStream(options.path, { encoding: "utf8" });
  const started = performance.now();
  const header: FixtureHeader = {
    fixture: 1,
    provider: options.provider,
    recordedAt: new Date().toISOString(),
    ...(options.scenario === undefined ? {} : { scenario: options.scenario }),
    ...(options.versions === undefined ? {} : { versions: options.versions }),
  };
  out.write(`${JSON.stringify(header)}\n`);
  // One shared promise: a second close() must still wait for the flush, or a caller that closes
  // after the process already exited would read a half-written file.
  let closing: Promise<void> | null = null;
  return {
    path: options.path,
    record(dir, data) {
      if (closing) return;
      const t = Math.round(performance.now() - started);
      out.write(`${JSON.stringify({ t, dir, data: scrubSecrets(data, options.scrub) })}\n`);
    },
    close() {
      closing ??= new Promise<void>((resolve) => out.end(resolve));
      return closing;
    },
  };
}

/**
 * The recorder for a new session when `MYTHRA_RECORD=1`, else null. Files land in
 * `MYTHRA_RECORD_DIR` (default `./recordings`) as `<provider>-<scenario>-<timestamp>.jsonl`.
 */
export function recorderFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: Omit<RecorderOptions, "path"> & { cwd?: string },
): FrameRecorder | null {
  if (env.MYTHRA_RECORD !== "1") return null;
  const dir = env.MYTHRA_RECORD_DIR ?? join(options.cwd ?? process.cwd(), "recordings");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = [options.provider, options.scenario, stamp].filter(Boolean).join("-");
  return createFileRecorder({ ...options, path: join(dir, `${name}.jsonl`) });
}

/** Parses one stdout line into frame data: JSON when it parses, else the raw string. */
export function frameData(line: string): unknown {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(line);
    } catch {
      return line;
    }
  }
  return line;
}
