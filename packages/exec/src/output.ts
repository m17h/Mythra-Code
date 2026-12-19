// Process output: a bounded in-memory tail plus, optionally, the full stream spilled to a file.
// Offsets count bytes since the output began, matching `OutputInfo.size` / `retainedFrom`.
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import path from "node:path";

export interface OutputBufferOptions {
  /** Bytes kept in memory. Older bytes fall out of the ring (and stay in the spill file). */
  capacityBytes: number;
  /** When set, every byte is appended here, unbounded. */
  spillPath?: string;
}

export class OutputBuffer {
  readonly capacityBytes: number;
  readonly spillPath: string | null;
  #chunks: Buffer[] = [];
  #retained = 0;
  #size = 0;
  #spill: WriteStream | null = null;
  #spillError: Error | null = null;
  #ended = false;

  constructor(options: OutputBufferOptions) {
    if (!(options.capacityBytes > 0)) throw new RangeError("capacityBytes must be positive");
    this.capacityBytes = options.capacityBytes;
    this.spillPath = options.spillPath ?? null;
    if (this.spillPath) {
      mkdirSync(path.dirname(this.spillPath), { recursive: true });
      this.#spill = createWriteStream(this.spillPath, { flags: "a" });
      this.#spill.on("error", (e) => {
        this.#spillError = e;
      });
    }
  }

  /** Total bytes ever appended. */
  get size(): number {
    return this.#size;
  }

  /** Offset of the oldest byte still held in memory. */
  get retainedFrom(): number {
    return this.#size - this.#retained;
  }

  /** True once bytes have fallen out of the in-memory ring. */
  get truncated(): boolean {
    return this.retainedFrom > 0;
  }

  get ended(): boolean {
    return this.#ended;
  }

  get spillError(): Error | null {
    return this.#spillError;
  }

  /** Append a chunk; returns the offset it starts at. */
  append(chunk: Uint8Array | string): number {
    if (this.#ended) throw new Error("OutputBuffer already ended");
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    const offset = this.#size;
    if (buf.length === 0) return offset;
    this.#size += buf.length;
    if (this.#spill && !this.#spillError) this.#spill.write(buf);
    if (buf.length >= this.capacityBytes) {
      this.#chunks = [buf.subarray(buf.length - this.capacityBytes)];
      this.#retained = this.capacityBytes;
      return offset;
    }
    this.#chunks.push(buf);
    this.#retained += buf.length;
    while (this.#retained > this.capacityBytes) {
      const head = this.#chunks[0] as Buffer;
      const excess = this.#retained - this.capacityBytes;
      if (head.length <= excess) {
        this.#chunks.shift();
        this.#retained -= head.length;
      } else {
        this.#chunks[0] = head.subarray(excess);
        this.#retained -= excess;
      }
    }
    return offset;
  }

  /** The retained bytes, or only the last `maxBytes` of them. */
  tail(maxBytes = this.capacityBytes): Buffer {
    const all = Buffer.concat(this.#chunks, this.#retained);
    if (this.#chunks.length > 1) this.#chunks = [all];
    return maxBytes >= all.length ? all : all.subarray(all.length - maxBytes);
  }

  /** The retained tail as text, starting at a whole UTF-8 character. */
  text(maxBytes?: number): string {
    const buf = this.tail(maxBytes);
    let start = 0;
    while (start < buf.length && start < 4 && ((buf[start] as number) & 0xc0) === 0x80) start++;
    return buf.subarray(start).toString("utf8");
  }

  /** Mark the output ended and flush the spill file. */
  async end(): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    const spill = this.#spill;
    if (!spill) return;
    await new Promise<void>((resolve) => {
      if (spill.destroyed) return resolve();
      spill.end(() => resolve());
      spill.once("error", () => resolve());
    });
  }
}
