// A text file kept compressed, that any part of can still be read without the rest: the text is cut
// into frames, each compressed on its own (zstd), with their sizes at the end.
//
//   frame 0 | frame 1 | … | each frame's packed size (u32) | text size (f64) | frame count (u32) | "MZF1"
//
// Every frame but the last holds exactly `FRAME` bytes of text. All numbers are little-endian.
import { isUtf8 } from "node:buffer";
import { type FileHandle, open } from "node:fs/promises";
import { promisify } from "node:util";
import { zstdCompress, zstdDecompress } from "node:zlib";

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

/** Part of the format: a file is read with the same number it was written with. */
const FRAME = 256 * 1024;
const MAGIC = 0x3146_5a4d; // "MZF1"
const TRAILER = 16;

/** Whether a file starting with `head` is text. A character cut at its end doesn't count against it. */
export function looksLikeText(head: Uint8Array): boolean {
  if (head.includes(0)) return false;
  for (let cut = 0; cut < 4; cut++) {
    if (isUtf8(head.subarray(0, Math.max(0, head.length - cut)))) return true;
  }
  return false;
}

/** Writes what `chunks` holds to a new file at `path`. */
export async function writePacked(
  path: string,
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<void> {
  const file = await open(path, "wx");
  try {
    const sizes: number[] = [];
    let total = 0;
    const add = async (text: Uint8Array) => {
      const packed = await compress(text);
      await file.writeFile(packed);
      sizes.push(packed.length);
      total += text.length;
    };
    let held: Uint8Array[] = [];
    let size = 0;
    for await (let chunk of chunks) {
      while (size + chunk.length >= FRAME) {
        const rest = FRAME - size;
        await add(Buffer.concat([...held, chunk.subarray(0, rest)]));
        chunk = chunk.subarray(rest);
        held = [];
        size = 0;
      }
      held.push(chunk);
      size += chunk.length;
    }
    if (size > 0) await add(Buffer.concat(held));
    const end = Buffer.alloc(sizes.length * 4 + TRAILER);
    let at = 0;
    for (const n of sizes) at = end.writeUInt32LE(n, at);
    at = end.writeDoubleLE(total, at);
    at = end.writeUInt32LE(sizes.length, at);
    end.writeUInt32LE(MAGIC, at);
    await file.writeFile(end);
  } finally {
    await file.close();
  }
}

/** Up to `length` bytes of the text from `offset`, and the whole text's size. */
export async function readPacked(
  file: FileHandle,
  offset: number,
  length: number,
): Promise<{ data: Buffer; size: number }> {
  const fileSize = (await file.stat()).size;
  const trailer = await readAt(file, fileSize - TRAILER, TRAILER);
  if (trailer.readUInt32LE(12) !== MAGIC) throw new Error("not a packed file");
  const size = trailer.readDoubleLE(0);
  const count = trailer.readUInt32LE(8);
  const end = Math.min(size, offset + length);
  if (offset >= end) return { data: Buffer.alloc(0), size };

  const index = await readAt(file, fileSize - TRAILER - count * 4, count * 4);
  const first = Math.floor(offset / FRAME);
  const last = Math.floor((end - 1) / FRAME);
  let at = 0;
  const parts: Buffer[] = [];
  for (let i = 0; i <= last; i++) {
    const packed = index.readUInt32LE(i * 4);
    if (i >= first) parts.push(await decompress(await readAt(file, at, packed)));
    at += packed;
  }
  const from = offset - first * FRAME;
  return { data: Buffer.concat(parts).subarray(from, from + end - offset), size };
}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await file.read(buf, 0, length, position);
  if (bytesRead !== length) throw new Error("a packed file is cut short");
  return buf;
}
