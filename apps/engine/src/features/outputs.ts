// Process outputs (protocol.md §5.8): the `outputs` rows, the `output` topic and `output.read`.
// Output text is batched (about every 50 ms) into `output` delta ops committed through the store,
// like streaming item text, so a subscriber's watermark covers it. The bytes themselves live in the
// source's buffer and in a spill file under the data dir, until output-archive.ts moves them.
import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { insertRow } from "@mythra/core";
import type { OutputId, OutputInfo } from "@mythra/protocol";
import { type Attached, notFound, type Tx } from "./base.ts";
import { archiveOutputs, readArchived } from "./output-archive.ts";

export type OutputSourceKind = OutputInfo["source"]["kind"];

/** The live side of an output: its in-memory tail. */
export interface OutputReader {
  tail(maxBytes: number): { text: string; size: number; retainedFrom: number };
}

interface Live {
  info: OutputInfo;
  reader: OutputReader | null;
  /** Folder of the spill file, when the source writes one. */
  spillDir: string | null;
  pending: { offset: number; data: string } | null;
  ended: boolean;
}

/** Bytes [offset, offset + length) of an output's text on the disk, and its whole size. */
type Kept = (offset: number, length: number) => Promise<{ data: Buffer; size: number }>;

/** The `output` topic's snapshot carries at most this much text (§3.3). */
export const TAIL_BYTES = 256 * 1024;
const FLUSH_MS = 50;

const routeOf = (id: string) => `output:${id}`;

export class Outputs {
  readonly #a: Attached;
  readonly #dir: string;
  readonly #live = new Map<string, Live>();
  #timer: (() => void) | null = null;
  #closing = false;

  constructor(a: Attached, dataDir: string) {
    this.#a = a;
    this.#dir = path.join(dataDir, "outputs");
  }

  /** The folder a source spills an output into (one folder per output id). */
  spillDir(outputId: string): string {
    return path.join(this.#dir, outputId);
  }

  /** Adds the `outputs` row to `tx` and starts tracking the output. */
  create(
    tx: Tx,
    o: { id: OutputId; kind: OutputSourceKind; sourceId: string; at: string; spill: boolean },
  ): void {
    tx.write(
      insertRow("outputs", {
        id: o.id,
        source_kind: o.kind,
        source_id: o.sourceId,
        size: 0,
        retained_from: 0,
        ended: false,
        created_at: o.at,
      }),
    );
    this.#live.set(o.id, {
      info: {
        id: o.id,
        source: { kind: o.kind, id: o.sourceId },
        size: 0,
        retainedFrom: 0,
        ended: false,
      },
      reader: null,
      spillDir: o.spill ? this.spillDir(o.id) : null,
      pending: null,
      ended: false,
    });
  }

  attachReader(id: string, reader: OutputReader): void {
    const live = this.#live.get(id);
    if (live) live.reader = reader;
  }

  /** New text at byte `offset`; published with the next flush. */
  append(id: string, offset: number, data: string): void {
    const live = this.#live.get(id);
    if (!live || live.ended || data === "") return;
    const p = live.pending;
    if (p && p.offset + Buffer.byteLength(p.data) === offset) p.data += data;
    else if (p) {
      // Not contiguous (shouldn't happen): publish what's pending first.
      void this.flush();
      live.pending = { offset, data };
    } else live.pending = { offset, data };
    live.info.size = Math.max(live.info.size, offset + Buffer.byteLength(data));
    this.#schedule();
  }

  /**
   * Writes pending text into `tx` (or a transaction of its own). `upsert` lists the source entity
   * to publish on the output topic when it ends.
   */
  flushInto(tx: Tx): void {
    for (const live of this.#live.values()) {
      const p = live.pending;
      if (!p) continue;
      live.pending = null;
      const id = live.info.id;
      tx.change({ op: "output", outputId: id, offset: p.offset, data: p.data }, [routeOf(id)]);
      const retained = live.reader?.tail(1).retainedFrom ?? live.info.retainedFrom;
      live.info.retainedFrom = retained;
      tx.write({
        sql: "UPDATE outputs SET size = max(size, ?), retained_from = ? WHERE id = ?",
        params: [live.info.size, retained, id],
      });
    }
  }

  flush(): Promise<void> {
    this.#timer?.();
    this.#timer = null;
    return this.#a.write((tx) => this.flushInto(tx));
  }

  /** The source ended: flush, mark the row ended, and publish its final entity on the topic. */
  end(tx: Tx, id: string): void {
    const live = this.#live.get(id);
    if (!live) return;
    this.flushInto(tx);
    live.ended = true;
    live.info.ended = true;
    tx.write({ sql: "UPDATE outputs SET ended = 1 WHERE id = ?", params: [id] });
  }

  /** Routes for the source entity's upsert, so output subscribers see it end. */
  routes(id: string): string[] {
    return [routeOf(id)];
  }

  /** Forget an ended output's live reader (its rows and spill file stay). */
  forget(id: string): void {
    const live = this.#live.get(id);
    if (live?.ended) this.#live.delete(id);
  }

  /** Lets a pass of `archive` end early. */
  close(): void {
    this.#closing = true;
  }

  /** Moves what ended outputs left in their folders to where it takes less room. */
  archive(): Promise<void> {
    const isLive = (id: string) => this.#live.has(id);
    return archiveOutputs(this.#a, this.#dir, isLive, () => this.#closing);
  }

  /** `kept` is its text on the disk, if there is any. */
  async #find(id: string): Promise<{ info: OutputInfo; live: Live | null; kept: Kept | null }> {
    const live = this.#live.get(id);
    if (live) {
      const info = { ...live.info, source: { ...live.info.source } };
      return { info, live, kept: await this.#spilled(live.spillDir) };
    }
    const row = await this.#a.store.get<{
      source_kind: OutputSourceKind;
      source_id: string;
      size: number;
      digest: string | null;
    }>("SELECT * FROM outputs WHERE id = ?", [id]);
    if (!row) throw notFound("output", id);
    const { digest } = row;
    const kept: Kept | null = digest
      ? (offset, length) => readArchived(this.#a, digest, offset, length)
      : await this.#spilled(this.spillDir(id));
    const size = kept ? (await kept(0, 0)).size : row.size;
    return {
      info: {
        id: id as OutputId,
        source: { kind: row.source_kind, id: row.source_id },
        size,
        retainedFrom: kept ? 0 : size,
        ended: true, // nothing is live for it in this engine process
      },
      live: null,
      kept,
    };
  }

  /** The `output` topic snapshot. */
  async snapshot(id: string): Promise<{ output: OutputInfo; tail: string; tailOffset: number }> {
    const { info, live, kept } = await this.#find(id);
    let tail = "";
    if (live?.reader) tail = live.reader.tail(TAIL_BYTES).text;
    else if (kept) {
      const from = Math.max(0, info.size - TAIL_BYTES);
      tail = wholeChars((await kept(from, TAIL_BYTES)).data, from).text;
    }
    // Bytes published but not yet flushed are in the tail too; the client places by offset.
    const size = Math.max(info.size, live?.reader?.tail(1).size ?? 0);
    return { output: { ...info, size }, tail, tailOffset: size - Buffer.byteLength(tail) };
  }

  /** `output.read`: the text on the disk when there is one, else what the live buffer still holds. */
  async read(
    id: string,
    offset: number,
    length: number,
  ): Promise<{ data: string; offset: number; eof: boolean }> {
    const { info, live, kept } = await this.#find(id);
    if (kept) {
      const r = wholeChars((await kept(offset, length)).data, offset);
      return { data: r.text, offset: r.offset, eof: info.ended && r.end >= info.size };
    }
    const held = live?.reader?.tail(Number.MAX_SAFE_INTEGER);
    if (!held) return { data: "", offset, eof: true };
    const buf = Buffer.from(held.text, "utf8");
    const base = held.size - buf.length;
    const from = Math.max(offset, base);
    const slice = buf.subarray(from - base, from - base + length);
    const r = wholeChars(slice, from);
    return { data: r.text, offset: r.offset, eof: info.ended && r.end >= held.size };
  }

  async #spilled(dir: string | null): Promise<Kept | null> {
    if (!dir) return null;
    const names = await readdir(dir).catch(() => []);
    const name = names.find((f) => f.endsWith(".log"));
    return name ? (offset, length) => readRange(path.join(dir, name), offset, length) : null;
  }

  #schedule(): void {
    if (this.#timer) return;
    this.#timer = this.#a.host.ports.clock.setTimer(FLUSH_MS, () => {
      this.#timer = null;
      this.flush().catch((err) => this.#a.log("output flush failed", err));
    });
  }
}

async function readRange(
  file: string,
  offset: number,
  length: number,
): Promise<{ data: Buffer; size: number }> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const buf = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
    const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
    return { data: buf.subarray(0, bytesRead), size };
  } finally {
    await fh.close();
  }
}

/** Drops a cut character at either end, so the text never splits a code point. */
function wholeChars(buf: Buffer, offset: number): { text: string; offset: number; end: number } {
  let start = 0;
  while (start < buf.length && start < 4 && ((buf[start] as number) & 0xc0) === 0x80) start++;
  let end = buf.length;
  for (let back = 1; back <= Math.min(4, end - start); back++) {
    const b = buf[end - back] as number;
    if ((b & 0xc0) === 0x80) continue;
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    if (need > back) end -= back;
    break;
  }
  return {
    text: buf.subarray(start, end).toString("utf8"),
    offset: offset + start,
    end: offset + end,
  };
}
