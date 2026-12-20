// What an image's bytes really are. The engine trusts no file name and no provider MIME hint: an
// image item's type comes from its magic bytes, and only PNG, JPEG, GIF and WebP pass. SVG is
// markup that can carry script, so it is never an image here; it can only be a sandboxed visual.
import type { ImageMime } from "@mythra/protocol";

export interface SniffedImage {
  mime: ImageMime;
  width?: number;
  height?: number;
}

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, at: number, s: string) =>
  startsWith(
    b,
    [...s].map((c) => c.charCodeAt(0)),
    at,
  );
const u16be = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 0x10000 + u16be(b, at + 2);

/** Dimensions only when they're plausible; a broken header still yields the type. */
function sized(mime: ImageMime, width: number, height: number): SniffedImage {
  return width > 0 && height > 0 && width <= 100_000 && height <= 100_000
    ? { mime, width, height }
    : { mime };
}

export function sniffImage(b: Uint8Array): SniffedImage | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return ascii(b, 12, "IHDR") ? sized("image/png", u32be(b, 16), u32be(b, 20)) : null;
  }
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) {
    return sized("image/gif", u16le(b, 6), u16le(b, 8));
  }
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return webp(b);
  if (startsWith(b, [0xff, 0xd8, 0xff])) return jpeg(b);
  return null;
}

function webp(b: Uint8Array): SniffedImage {
  if (ascii(b, 12, "VP8X")) return sized("image/webp", u24le(b, 24) + 1, u24le(b, 27) + 1);
  if (ascii(b, 12, "VP8L") && b[20] === 0x2f) {
    const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
    return sized("image/webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (ascii(b, 12, "VP8 ")) {
    return sized("image/webp", u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  }
  return { mime: "image/webp" };
}

/** Walks the JPEG markers to the first start-of-frame. */
function jpeg(b: Uint8Array): SniffedImage {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return { mime: "image/jpeg" };
    const marker = b[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) return sized("image/jpeg", u16be(b, at + 7), u16be(b, at + 5));
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    at += 2 + u16be(b, at + 2);
  }
  return { mime: "image/jpeg" };
}
