// Reads one log from where the last scan stopped. A plain log resumes at the end of the last
// complete line it read, so lines appended since are read once and a half-written last line waits
// for the next scan. A compressed log is read whole whenever it changes; every request has a fixed
// key, so reading anything twice never counts it twice.
//
// Worker-loadable: Node built-ins and relative imports only.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, openSync, readSync, statSync } from "node:fs";
import { createZstdDecompress } from "node:zlib";
import { CLAUDE_MARKERS, claudeEvent } from "./claude-log.ts";
import { CODEX_MARKERS, type CodexState, codexEvent, newCodexState } from "./codex-log.ts";
import { type LogFamily, mergeCopies, type SessionFacts, type UsageEvent } from "./events.ts";
import { LineSplitter } from "./lines.ts";

/** Where a log was read up to. Stored with the rows it produced, in one transaction. */
export interface FileCursor {
  /** Size and modification time when it was read: a log that shows the same is skipped. */
  readonly size: number;
  readonly mtimeMs: number;
  /** Bytes read through the end of the last complete line. */
  readonly offset: number;
  /** A hash of the bytes just before `offset`, to notice a log replaced by another. */
  readonly tail: string | null;
  /** The parser's state at `offset` (Codex rollouts). */
  readonly state: CodexState | null;
}

export interface FileScan {
  /** One per request, copies within the file already merged. */
  readonly events: UsageEvent[];
  /** What the lines read said about sessions (a sub-agent's root, who paid), by session. */
  readonly sessions: ReadonlyMap<string, SessionFacts>;
  readonly cursor: FileCursor;
  /** Complete lines that had a marker but weren't JSON. */
  readonly malformed: number;
  readonly oversized: number;
  /** True when the log had to be read from the start again. */
  readonly restarted: boolean;
}

const CHUNK = 4 * 1024 * 1024;
const TAIL = 64;

export const isCompressed = (path: string): boolean => path.endsWith(".zst");

/** Collects a file's events, merging copies of one request. */
class Collector {
  readonly events = new Map<number, UsageEvent>();
  readonly sessions = new Map<string, SessionFacts>();
  malformed = 0;
  readonly state: CodexState | null;
  readonly #family: LogFamily;

  constructor(family: LogFamily, state: CodexState | null) {
    this.#family = family;
    this.state = family === "codex" ? (state ?? newCodexState()) : null;
  }

  splitter(): LineSplitter {
    const codex = this.#family === "codex";
    return new LineSplitter(
      { markers: codex ? CODEX_MARKERS : CLAUDE_MARKERS, match: "any" },
      (line) => this.line(line),
    );
  }

  line(bytes: Buffer): void {
    let json: unknown;
    try {
      json = JSON.parse(bytes.toString("utf8"));
    } catch {
      this.malformed++;
      return;
    }
    const facts = (session: string, f: SessionFacts) =>
      this.sessions.set(session, { ...this.sessions.get(session), ...f });
    const e = this.state ? codexEvent(json, this.state, facts) : claudeEvent(json, facts);
    if (!e) return;
    const seen = this.events.get(e.id);
    this.events.set(e.id, seen ? mergeCopies(seen, e) : e);
  }
}

function tailHash(fd: number, offset: number): string | null {
  if (offset === 0) return null;
  const n = Math.min(TAIL, offset);
  const buf = Buffer.alloc(n);
  if (readSync(fd, buf, 0, n, offset - n) !== n) return null;
  return createHash("sha1").update(buf).digest("hex").slice(0, 16);
}

/** Reads a log from its cursor (or from the start), returning its events and the new cursor. */
export async function scanFile(
  path: string,
  family: LogFamily,
  previous: FileCursor | null,
): Promise<FileScan> {
  const stat = statSync(path);
  if (isCompressed(path)) return scanCompressed(path, family, stat.size, stat.mtimeMs);
  const fd = openSync(path, "r");
  try {
    const resumable =
      previous !== null &&
      previous.offset <= stat.size &&
      previous.tail === tailHash(fd, previous.offset);
    const start = resumable ? previous.offset : 0;
    const collector = new Collector(family, resumable ? previous.state : null);
    const splitter = collector.splitter();
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = start;
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, pos);
      if (n === 0) break;
      pos += n;
      splitter.push(buf.subarray(0, n));
    }
    const offset = start + splitter.consumed;
    return {
      events: [...collector.events.values()],
      sessions: collector.sessions,
      cursor: {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        offset,
        tail: tailHash(fd, offset),
        state: collector.state,
      },
      malformed: collector.malformed,
      oversized: splitter.oversized,
      restarted: previous !== null && !resumable,
    };
  } finally {
    closeSync(fd);
  }
}

async function scanCompressed(
  path: string,
  family: LogFamily,
  size: number,
  mtimeMs: number,
): Promise<FileScan> {
  const collector = new Collector(family, null);
  const splitter = collector.splitter();
  const input = createReadStream(path, { highWaterMark: 1 << 20 }).pipe(
    createZstdDecompress({ chunkSize: 1 << 20 }),
  );
  for await (const chunk of input) splitter.push(chunk as Buffer);
  return {
    events: [...collector.events.values()],
    sessions: collector.sessions,
    cursor: { size, mtimeMs, offset: size, tail: null, state: null },
    malformed: collector.malformed,
    oversized: splitter.oversized,
    restarted: false,
  };
}
